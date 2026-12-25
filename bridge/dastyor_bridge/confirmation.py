"""Asking the user before a risky step, and matching answers to questions."""

import asyncio
import re
from itertools import count

from .gate import risky_verb, uzbek_verb

PLAIN_QUESTION = "Continue?"
PLAIN_ALLOW = "Allow"
TAKE_OVER = "Take over your mouse and keyboard"
TAKE_OVER_ALLOW = "Take over"

# Risky verbs as step titles often carry them, and as a question should.
_INSTRUCTIONS = {
    "sending": "Send",
    "deleting": "Delete",
    "paying": "Pay",
    "submitting": "Submit",
    "purchasing": "Purchase",
    "buying": "Buy",
    "entering": "Enter",
    "typing": "Type",
    "emptying": "Empty",
    "removing": "Remove",
    "posting": "Post",
    "publishing": "Publish",
    "transferring": "Transfer",
    "confirming": "Confirm",
}


# These are written without spaces between words, or with the verb last: a title's first word need not be its verb.
_CJK = re.compile("[\u3005-\u30ff\u3400-\u9fff\uac00-\ud7af\uff66-\uff9f\U00020000-\U0003ffff]")
# An Uzbek title too has its verb last ("Saqlash tugmasini bosish", press the Save button). It is known by the letters
# oʻ and gʻ (not by "video's"), by a last word that is one of the usual step verbs, or by its object in -ni.
_UZBEK = re.compile(
    r"\b\w*[og]['’ʻʼ‘`´](?!(?:s|d|ll|re|ve|clock)\b)\w"
    r"|\b(?:(?:bos|och|yop|yoz|kirit|qidir)(?:ing|ish)?|(?:tanla|saqla)(?:ng|sh)?)\W*$"
    r"|^\W*\w+ni\s(?:.*\s)?\w+(?:sh|ng|la)\W*$", re.IGNORECASE)
_NO_BUTTON = ("b", "man", "miz", "san", "siz", "di", "ti")  # "o'chirib" and "yuboryapman" do not go on a button


def _verb_and_rest(title: str) -> tuple[str, str]:
    """The title's first word, reworded as an instruction if it is a known -ing form, and what follows it."""
    first, _, rest = title.strip().partition(" ")
    return _INSTRUCTIONS.get(first.lower(), first), rest.strip()


def question_for(title: str) -> str:
    """The step title turned into a question, such as "Send the reply?"."""
    text = " ".join(_verb_and_rest(title)).rstrip(".!?… ").strip()
    return f"{text}?" if text else PLAIN_QUESTION


def take_over_question(title: str, keys_into: str | None = None) -> str:
    """Asking for your mouse and keyboard for this step, such as "Take over your mouse and keyboard to click Save?".

    keys_into: the app in front, for a step whose keys go to whichever app that is.
    """
    text = " ".join(_verb_and_rest(title)).rstrip(".!?… ").strip()
    if text and _verb_last(title):
        question = f"{TAKE_OVER}: {text}?"
    else:
        question = f"{TAKE_OVER} to {text[0].lower()}{text[1:]}?" if text else f"{TAKE_OVER}?"
    if keys_into:
        question += f" The keys go to {keys_into}, the app in front now."
    return question


def _known_verb(word: str) -> bool:
    return word.capitalize() in _INSTRUCTIONS.values() or risky_verb(word)


def _verb_last(title: str) -> bool:
    """Whether this is an Uzbek title: its first word is what the step is about, not what it does."""
    return not _known_verb(_verb_and_rest(title)[0]) and bool(uzbek_verb(title) or _UZBEK.search(title))


def allow_label(title: str) -> str:
    """The word on the button that lets the step run: its verb, or a plain word when the first one may be no verb."""
    verb, _ = _verb_and_rest(title)
    if verb and _verb_last(title):
        verb = " ".join((uzbek_verb(title) or "").split())
        if verb.casefold().endswith(_NO_BUTTON):
            return PLAIN_ALLOW
    if not verb or (_CJK.search(title) and not _known_verb(verb)):
        return PLAIN_ALLOW
    return verb.capitalize()


class Confirmations:
    """Open questions, each waiting for the answer that carries its id."""

    def __init__(self):
        self._ids = count(1)
        self._open: dict[str, asyncio.Future[bool]] = {}

    def open(self) -> tuple[str, "asyncio.Future[bool]"]:
        request_id = f"c{next(self._ids)}"
        answer = asyncio.get_running_loop().create_future()
        self._open[request_id] = answer
        answer.add_done_callback(lambda _: self._open.pop(request_id, None))
        return request_id, answer

    @property
    def waiting(self) -> bool:
        """Whether a question is on screen now."""
        return bool(self._open)

    def answer(self, request_id: str, allow: bool) -> None:
        pending = self._open.get(request_id)
        if pending is not None and not pending.done():
            pending.set_result(allow)
