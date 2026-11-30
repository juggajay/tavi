// This evaluator uses two stacks. It imports none of the first parser's code.
export function evaluateSecond(source: string): number {
  const tokens = source.toLowerCase().match(/(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|[a-z]+|[^\s]/g) ?? [];
  const values: number[] = [], ops: string[] = [], calls: { name: string; base: number }[] = [];
  const priority: Record<string, number> = { "+": 1, "-": 1, "*": 2, "/": 2, "u+": 3, "u-": 3, "^": 4 };
  const rad = Math.PI / 180;
  const functions: Record<string, (...v: number[]) => number> = {
    sqrt: Math.sqrt, abs: Math.abs, floor: Math.floor, ceil: Math.ceil, min: Math.min, max: Math.max,
    round: (v, n = 0) => Math.round(v * 10 ** n) / 10 ** n,
    sin: v => Math.sin(v * rad), cos: v => Math.cos(v * rad), tan: v => Math.tan(v * rad),
    asin: v => Math.asin(v) / rad, acos: v => Math.acos(v) / rad, atan: v => Math.atan(v) / rad,
  };
  const reduce = () => {
    const op = ops.pop()!, b = values.pop()!;
    if (op === "u-" || op === "u+") { values.push(op === "u-" ? -b : b); return; }
    const a = values.pop()!;
    values.push(op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : op === "/" ? a / b : a ** b);
  };
  let operand = true;
  for (let i = 0; i < tokens.length; i++) {
    let t = tokens[i];
    if (/^(?:\d|\.)/.test(t)) { values.push(Number(t)); operand = false; continue; }
    if (t === "pi") { values.push(Math.PI); operand = false; continue; }
    if (Object.hasOwn(functions, t)) { ops.push(`fn:${t}`); continue; }
    if (t === "(") {
      const name = ops.at(-1)?.startsWith("fn:") ? ops.pop()!.slice(3) : "";
      calls.push({ name, base: values.length }); ops.push("("); operand = true; continue;
    }
    if (t === "," || t === ")") {
      while (ops.length && ops.at(-1) !== "(") reduce();
      if (t === ")") {
        if (ops.pop() !== "(") throw new Error("The second working has an unmatched bracket.");
        const call = calls.pop()!;
        if (call.name) values.push(functions[call.name](...values.splice(call.base)));
      }
      operand = t === ","; continue;
    }
    if (t === "×") t = "*";
    if (t === "÷") t = "/";
    if (operand && (t === "+" || t === "-")) { ops.push(`u${t}`); continue; }
    if (!(t in priority)) throw new Error("The second working cannot read this expression.");
    while (ops.length && ops.at(-1)! in priority && (priority[ops.at(-1)!] > priority[t] || (priority[ops.at(-1)!] === priority[t] && t !== "^"))) reduce();
    ops.push(t); operand = true;
  }
  while (ops.length) reduce();
  if (values.length !== 1 || !Number.isFinite(values[0])) throw new Error("The second working has no finite answer.");
  return values[0];
}
