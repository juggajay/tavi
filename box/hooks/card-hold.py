#!/usr/bin/python3
# Tavi's card-number check on a bot's own engine calls (18 December 2026). The engine runs it before each browser or
# terminal call (src/hq/engines/hermes.ts CARD_HOOK) with the call as JSON on stdin. A call whose own words carry what is
# plainly a payment card number is refused with plain words; anything else, and anything this script cannot read, goes
# through. Local and small: no network, no files, nothing that waits. Bots never type or send card numbers.
# Twin of src/hq/holds/cards.ts: the unit tests hold both to the same examples.
import json
import re
import sys

SHAPES = re.compile(r"(?<![0-9])([0-9]{13,19}|[0-9]{4}([ -])[0-9]{4}\2[0-9]{4}\2[0-9]{4}(?:\2[0-9]{3})?|[0-9]{4}([ -])[0-9]{6}\3[0-9]{4,5})(?![0-9])")
WORDS = ("Held by Tavi: this call carries what looks like a payment card number, so it was not run. "
         "Bots never type or send card numbers or card security codes. Stop and tell him what the page needs; "
         "he can enter card details himself by taking control of your screen. "
         "If it is not a card number (an order or tracking number), tell him that and ask him to enter it himself.")


def brand(d):
    n = len(d)
    two, three, four = int(d[:2]), int(d[:3]), int(d[:4])
    if d[0] == "4":
        return n in (16, 19)
    if 51 <= two <= 55 or 2221 <= four <= 2720:
        return n == 16
    if two in (34, 37):
        return n == 15
    if four == 6011 or two == 65 or 644 <= three <= 649:
        return 16 <= n <= 19
    if 3528 <= four <= 3589:
        return 16 <= n <= 19
    if 300 <= three <= 305 or two in (36, 38, 39):
        return 14 <= n <= 19
    if two == 62:
        return 16 <= n <= 19
    return False


def luhn(d):
    total = 0
    for i, ch in enumerate(reversed(d)):
        x = ord(ch) - 48
        if i % 2 == 1:
            x *= 2
            if x > 9:
                x -= 9
        total += x
    return total % 10 == 0


def card_in(text):
    if not isinstance(text, str) or len(text) < 13:
        return False
    for m in SHAPES.finditer(text):
        digits = re.sub(r"[^0-9]", "", m.group(1))
        if brand(digits) and luhn(digits):
            return True
    return False


def words_in(value, depth=0):
    if depth > 20:
        return
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for k, v in value.items():
            yield str(k)
            yield from words_in(v, depth + 1)
    elif isinstance(value, (list, tuple)):
        for v in value:
            yield from words_in(v, depth + 1)


def main():
    try:
        payload = json.loads(sys.stdin.read(4 * 1024 * 1024) or "{}")
        call = payload.get("tool_input") if isinstance(payload, dict) else None
        if any(card_in(w) for w in words_in(call)):
            sys.stdout.write(json.dumps({"action": "block", "message": WORDS}))
    except BaseException:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
