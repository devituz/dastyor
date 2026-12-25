# coding: utf-8
# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.

"""Compose application discovery and scoped element lookup."""

from __future__ import annotations

from contextlib import asynccontextmanager
from dataclasses import replace
from typing import TYPE_CHECKING, cast

from computer_use.errors import ComputerUseError
from computer_use.interaction.query.model import FindLease
from computer_use.interaction.query.passes.build_lookup_snapshot import (
    stage as build_lookup_snapshot,
)
from computer_use.interaction.query.passes.find_element import stage as find_element
from computer_use.interaction.query.passes.prepare_element_lookup import (
    stage as prepare_element_lookup,
)
from computer_use.interaction.query.scope import app_context
from computer_use.interaction.read.accessibility.pipeline import AccessibilityReadPipeline
from computer_use.interaction.read.acquisition.scope.pipeline import WorkingScopeDiscoveryPipeline
from computer_use.native.scopes import window_binding
from computer_use.pipeline import Contract, Pipeline, Scope, Sequence
from computer_use.pipeline.core import Node

if TYPE_CHECKING:
    from typing import AsyncIterator, Callable, Mapping

    from computer_use.interaction.controller import SessionController
    from computer_use.interaction.query.model import FindPlan
    from computer_use.interaction.read.accessibility.snapshot import ReadCaptureHandle
    from computer_use.interaction.records import ElementSnapshot
    from computer_use.interaction.requests import FindElement, InteractionRequest
    from computer_use.pipeline.core import Control, Step


class AppScopeReconciliation(Node["FindPlan", "FindPlan"]):
    """Reconcile a query or input target with the App's current window context.

    When the supplied predicate requests reconciliation, recheck the previously
    observed modal-parent chain and update the plan's target.
    Otherwise the prepared plan continues unchanged.

    Attributes:
        controller: Session services providing the working-window reader.
        required: Predicate selecting plans that need their App context reconciled.
    """

    def __init__(self, controller: SessionController, required: Callable[[FindPlan], bool]) -> None:
        self.controller, self.required = (controller, required)
        self.children = (WorkingScopeDiscoveryPipeline(controller.reader),)
        super().__init__("ReconcileAppScope", Contract(object, object, self.children[0].contract.effects))

    async def _arun(self, plan: FindPlan, control: Control) -> FindPlan:
        if not self.required(plan):
            return plan
        state = plan.state
        target = await app_context(
            self.controller.reader,
            cast("WorkingWindow", state.selection),
            cast("AppObservation", state.observation),
            plan.target,
            cast("Remaining", plan.remaining),
            _control=control,
        )
        return replace(plan, target=target)

    def _run(self, value: FindPlan, control: Control) -> FindPlan:
        raise TypeError("Scope reconciliation requires arun()")


class RenamedDuringLookup(ComputerUseError):
    """The matched element carries another name by its last read; a caller with time left may search again."""

    def __init__(self) -> None:
        super().__init__({
            "code": "stale_target", "effect": "none", "target": "element path",
            "detail": "The element was renamed while it was being looked up. Observe the window again.",
        })


def newest_name_facts(platform: str, capture: ReadCaptureHandle, node: str) -> Mapping[str, object]:
    """The newest role and name of an element, from what was just read.

    Windows can report that a control has no name as a state instead of an empty string. The matcher reads both as an
    empty name. The view of the element drops the state, so it is looked up here; a failed read stays "not read".
    """
    facts = dict(capture.node_view(node, ("role", "name", "description")) or {})
    if platform == "windows" and facts and "name" not in facts:
        rows = capture.lookup_evidence(["Name"])["nodes"]
        status = next((row["fieldStatus"].get("Name", {}) for row in rows if row["node"] == node), {})
        if status.get("state") in ("unsupported", "absent"):
            facts["name"] = ""
    return facts


def renamed_since_match(platform: str, facts: Mapping[str, object], condition: Mapping[str, object]) -> bool:
    """Whether a matched element's newest facts carry a different name from the one that was asked for.

    Matching reads the name once, and the search for a second match can take seconds after that. Only a name that was
    read counts: an element whose name is missing here is left as matched, and so is one with an empty name on macOS
    and Linux, where a label can have supplied it. On Windows an empty name is the provider's whole answer. A Windows
    menu item can be asked for by its label alone, without the shortcut after the tab.
    """
    if "name" not in condition:
        return False
    expected = condition["name"]
    name = facts.get("name")
    if platform != "windows" and name in (None, ""):
        name = facts.get("description")
    if not isinstance(name, str) or name == expected or (not name and platform != "windows"):
        return False
    if platform == "windows" and facts.get("role") == "menu_item":
        label, _, shortcut = name.partition("\t")
        wanted, _, wanted_shortcut = str(expected).partition("\t")
        other_shortcut = shortcut.strip().casefold() != wanted_shortcut.strip().casefold()
        return label != wanted or bool(shortcut and wanted_shortcut and other_shortcut)
    return True


class FindFacts(Node["FindLease", "FindLease"]):
    """Collect facts beneath the element selected by path lookup.

    Collection uses the lookup's open native lease and query-scope kind.
    The resulting semantic snapshot is attached to the lease record for
    element-snapshot construction.

    Attributes:
        controller: Session fact reader used to collect the selected subtree.
    """

    def __init__(self, controller: SessionController) -> None:
        self.controller = controller
        self.children = (AccessibilityReadPipeline(controller.reader.reader),)
        super().__init__("ReadLookupFacts", Contract(FindLease, FindLease, self.children[0].contract.effects))

    async def _arun(self, value: FindLease, control: Control) -> FindLease:
        collect = self.controller.reader.reader.collect
        tree = await collect(
            value.read,
            node=cast("Binding", value.selected).node,
            scope_kind=value.plan.state.query_scope_kind,
            strict_window=value.plan.request.strict_window,
            _control=control,
        )
        # The selected node was read again just now. A page that reuses one control for another item renames it while
        # the search goes on, and the element found under the old name is then not the one that was asked for.
        selected = cast("Binding", value.selected).node
        platform = self.controller.port.platform
        facts = newest_name_facts(platform, tree.capture, selected)
        if renamed_since_match(platform, facts, dict(value.plan.request.path[-1])):
            raise RenamedDuringLookup()
        return replace(value, tree=tree)

    def _run(self, value: FindLease, control: Control) -> FindLease:
        raise TypeError("Lookup facts require arun()")


class FindElementPipeline(Pipeline["FindElement", "ElementSnapshot"]):
    """Resolve an element path and construct its retained observation data.

    Lookup runs within the owning handle's observed scope and a shared call
    budget. The result pairs the matched native binding with captured text
    and child-relation sources for subsequent element operations.

    Attributes:
        controller: Session query roots, handle state, native leases, and fact reader.
    """

    def __init__(self, controller: SessionController) -> None:
        self.controller = controller
        super().__init__(root=self.build())

    def build(self) -> Step[FindElement, ElementSnapshot]:
        controller = self.controller

        @asynccontextmanager
        async def call(plan: FindPlan, control: Control) -> AsyncIterator[FindPlan]:
            with controller.port.calls.claim(30000) as remaining:
                yield replace(plan, remaining=remaining)

        @asynccontextmanager
        async def lease(plan: FindPlan, control: Control) -> AsyncIterator[FindLease]:
            async with controller.port.calls.operation(
                window_binding(plan.target), cast("Remaining", plan.remaining)
            ) as read:
                yield FindLease(plan, read)

        return Sequence(
            name="FindElementPipeline",
            steps=[
                # The pipeline shares retained bindings with their owning service.
                # pylint: disable-next=protected-access
                prepare_element_lookup(query_root=controller._query_root, state_of=controller.state),
                Scope(
                    name="LookupCallScope",
                    using=call,
                    body=Sequence(
                        name="LookupInCall",
                        steps=[
                            AppScopeReconciliation(
                                controller,
                                lambda plan: (
                                    plan.state.selection is not None
                                    and plan.state.observation is not None
                                    and (plan.target == plan.state.observation.target)
                                ),
                            ),
                            Scope(
                                name="LookupNativeScope",
                                using=lease,
                                body=Sequence(
                                    name="LookupFactCollection",
                                    steps=[find_element(port=controller.port), FindFacts(controller)],
                                ),
                            ),
                        ],
                    ),
                ),
                build_lookup_snapshot(
                    # pylint: disable-next=protected-access
                    native_snapshots=controller._native_snapshots,
                ),
            ],
        )


class QueryPipeline(Pipeline["InteractionRequest", "QueryResult"]):
    """Enter the session's element lookup flow.

    Element queries resolve a path and return the matched snapshot.

    Attributes:
        controller: Session services passed to the lookup pipeline.
    """

    def __init__(self, controller: SessionController) -> None:
        self.controller = controller
        super().__init__(root=self.build())

    def build(self) -> Step[InteractionRequest, QueryResult]:
        controller = self.controller
        return FindElementPipeline(controller)


if TYPE_CHECKING:
    from computer_use.interaction.records import Remaining
    from computer_use.native.contracts import Binding
    from computer_use.native.scopes import WorkingWindow
if TYPE_CHECKING:
    from computer_use.interaction.records import QueryResult
if TYPE_CHECKING:
    from computer_use.interaction.read.model import AppObservation
if TYPE_CHECKING:
    pass
