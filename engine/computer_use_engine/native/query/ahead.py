# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.

"""Fill in the unread nodes of a search with few native requests.

Facts read ahead wait outside the graph. A node joins it, with what is below
it, only when the search reaches that node, as if it was read at that moment.
The search order, the node limit and the matching rules therefore stay the
same, and a node that was not read well enough is read again on its own.
"""

from collections import deque
from dataclasses import dataclass

from computer_use.errors import ComputerUseError
from computer_use.native.query.graph import NativeGraph
from computer_use.native.semantics import field_value, role_name

SEVERAL_NODES = "nativeReadSeveralNodes"
MAX_START_NODES = 256
MAX_REQUEST_NODES = 2000  # The protocol refuses a larger maxNodes.
_ENDED = ("cancelled", "deadline_exceeded")
_LAYOUT_ROLES = ("group", "unknown", "scrollArea", "menu")


@dataclass(frozen=True)
class _Ahead:
    batch: dict
    node: dict
    relations: tuple


def _is_read(node, relations):
    """A body or relation cut short by the batch's own limits needs its own read."""
    if any(status.get("state") == "timeout" for status in node["fieldStatus"].values()):
        return False
    return not any(
        edge["state"] == "timeout" or edge["state"] == "partial" and edge["certainty"] == "unknown"
        for edge in relations
    )


class ReadAhead(NativeGraph):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.ahead, self.alone = {}, set()
        self.search = None
        self.read_several = self.operation is not None and SEVERAL_NODES in getattr(self.port, "capabilities", ())
        # An older Windows driver never got a deep page; it reads as it did before.
        self.read_deep_pages = self.operation is not None and (self.platform != "windows" or self.read_several)

    def _room(self):
        return min(MAX_REQUEST_NODES, self.max_nodes - len(self.nodes) - len(self.ahead))

    async def _read_ahead(self, token):
        """Read this node together with the next unread ones, where the driver can."""
        if token not in self.ahead and self.read_several and token not in self.alone:
            others = self._later_unread(token, min(self._room(), MAX_START_NODES) - 1)
            if others:
                await self._read_batch(token, others)
        if token in self.ahead and len(self.nodes) < self.max_nodes:
            self._remember_nodes(self._take(token))

    async def _read_batch(self, token, others):
        try:
            batch = await self._collect_nodes(token, self._room(), self.max_depth, also_nodes=others)
        except ComputerUseError as error:
            # Only the first node is refused as outside; the search skips it.
            if error.code in _ENDED or error.code == "outside_window_scope":
                raise
            # Let the single read report what is wrong with this node, if anything is.
            self.read_several = False
            return
        self._keep(batch, batch["nodes"])
        # A slow driver stops early: the nodes after the last one it read can
        # start the next batch. The others it passed over are read alone.
        asked = [token, *others]
        read = [index for index, node in enumerate(asked) if node in self.ahead]
        self.alone.update(node for node in asked[: read[-1] if read else None] if node not in self.ahead)

    async def _collect_page(self, token, limit, page):
        """Read what is below the page's targets now, not in a request per target."""
        # The source node is already in the graph, but it counts in the request.
        room = min(MAX_REQUEST_NODES, self._room() + 1)
        if not self.read_deep_pages or room <= limit:
            return await super()._collect_page(token, limit, page)
        try:
            batch = await self._collect_nodes(token, room, self.max_depth, relation_page=page)
        except ComputerUseError as error:
            if error.code in _ENDED:
                raise
            # One vanished object can fail a whole deep read. Read as before.
            self.read_deep_pages = False
            return await super()._collect_page(token, limit, page)
        direct = {token}
        for edge in batch["relations"]:
            if edge["source"] == token:
                direct.update(edge["targets"])
        near = [node for node in batch["nodes"] if node["node"] in direct][:limit]
        kept = {node["node"] for node in near}
        self._keep(batch, [node for node in batch["nodes"] if node["node"] not in kept])
        return self._part(batch, near, [edge for edge in batch["relations"] if edge["source"] in kept], token)

    @staticmethod
    def _part(batch, nodes, relations, root):
        outside = set(batch.get("outsideWindowNodes", ()))
        named = {target for edge in relations for target in edge["targets"]}
        return {
            **batch,
            "roots": [root],
            "nodes": nodes,
            "relations": relations,
            "outsideWindowNodes": sorted(outside & named),
        }

    def _keep(self, batch, nodes):
        relations = {}
        for edge in batch["relations"]:
            relations.setdefault(edge["source"], []).append(edge)
        for node in nodes:
            token = node["node"]
            edges = tuple(relations.get(token, ()))
            if token not in self.nodes and token not in self.ahead and _is_read(node, edges):
                self.ahead[token] = _Ahead(batch, node, edges)

    def _take(self, token):
        """The part of one batch that a read of this node alone would return."""
        batch, room = self.ahead[token].batch, min(MAX_REQUEST_NODES, self.max_nodes - len(self.nodes))
        waiting, nodes, relations = deque([token]), [], []
        while waiting and len(nodes) < room:
            held = self.ahead.get(waiting.popleft())
            if held is None or held.batch is not batch:
                continue
            del self.ahead[held.node["node"]]
            nodes.append(held.node)
            relations.extend(held.relations)
            for edge in held.relations:
                if edge["property"] != self.relations.get("parent"):
                    waiting.extend(edge["targets"])
        return self._part(batch, nodes, relations, token)

    def _later_unread(self, token, count):
        """Unread nodes this search will reach next, from the facts it already has.

        This only chooses what to read early. A wrong guess costs one read; it
        never adds a node to the search or takes one out.
        """
        if self.search is None or count < 1:
            return []
        stack, visited, step, wanted = self.search
        waiting = [node for node, entering in stack if entering]
        seen, unread = {token}, []
        while waiting and len(unread) < count:
            current = waiting.pop()
            if current in seen or current in visited or current in self.outside_window_nodes:
                continue
            seen.add(current)
            held = self.ahead.get(current)
            node = self.nodes.get(current) or held and held.node
            if node is None:
                if current not in self.alone:
                    unread.append(current)
            elif self._goes_below(current, node, step, wanted):
                edges = held.relations if held else [
                    self.edges[key]
                    for key in ((current, name) for name in (self.relations["children"], *self.follow_relations))
                    if key in self.edges
                ]
                for edge in reversed(edges):
                    if edge["property"] == self.relations["children"] or edge["property"] in self.follow_relations:
                        waiting.extend(reversed(edge["targets"]))
        return unread

    def _goes_below(self, token, node, step, wanted):
        role = role_name(self.platform, field_value(self.platform, node, "role"))
        if token != self.root.node and role in ("window", "sheet"):
            return field_value(self.platform, node, "windowContentScope") == "content"
        if step:
            return role in _LAYOUT_ROLES
        if wanted == "textField" and role == "textField":
            return False
        return wanted not in ("window", "sheet", "menuBar")
