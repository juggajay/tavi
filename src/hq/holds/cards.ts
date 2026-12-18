// What is plainly a payment card number (18 December 2026: a bot's browser must not type card numbers). One check,
// written once in plain JavaScript, so the page hold (page-script.ts) runs the very same words in the browser that
// Tavi's own code runs here. box/hooks/card-hold.py is its twin for the engine's tool calls; the tests hold the two to
// the same examples.
//
// "Plainly": a known card brand's first digits, that brand's length, and the check digit (Luhn), written as one run of
// digits or in the groups a card is printed in (4 4 4 4, 4 6 5, 4 6 4, 4 4 4 4 3) with one kind of gap. An order
// number, a barcode, a long time stamp or a phone number does not usually pass all three; a number that is part of a
// longer run of digits never does.
export const CARD_JS = String.raw`function cardIn(text) {
  if (typeof text !== "string" || text.length < 13) return false;
  var shapes = /(^|[^0-9])([0-9]{13,19}|[0-9]{4}([ -])[0-9]{4}\3[0-9]{4}\3[0-9]{4}(\3[0-9]{3})?|[0-9]{4}([ -])[0-9]{6}\5[0-9]{4,5})(?![0-9])/g;
  var brand = function (d) {
    var n = d.length, two = +d.slice(0, 2), three = +d.slice(0, 3), four = +d.slice(0, 4);
    if (d[0] === "4") return n === 16 || n === 19;
    if ((two >= 51 && two <= 55) || (four >= 2221 && four <= 2720)) return n === 16;
    if (two === 34 || two === 37) return n === 15;
    if (four === 6011 || two === 65 || (three >= 644 && three <= 649)) return n >= 16 && n <= 19;
    if (four >= 3528 && four <= 3589) return n >= 16 && n <= 19;
    if ((three >= 300 && three <= 305) || two === 36 || two === 38 || two === 39) return n >= 14 && n <= 19;
    if (two === 62) return n >= 16 && n <= 19;
    return false;
  };
  var luhn = function (d) {
    var sum = 0;
    for (var i = 0; i < d.length; i++) {
      var x = d.charCodeAt(d.length - 1 - i) - 48;
      if (i % 2 === 1) { x = x * 2; if (x > 9) x -= 9; }
      sum += x;
    }
    return sum % 10 === 0;
  };
  var m;
  shapes.lastIndex = 0;
  while ((m = shapes.exec(text))) {
    var digits = m[2].replace(/[^0-9]/g, "");
    if (brand(digits) && luhn(digits)) return true;
  }
  return false;
}`;

/** True when the text carries what is plainly a payment card number. */
export const cardNumberIn: (text: string) => boolean = new Function(`${CARD_JS}\nreturn cardIn;`)();
