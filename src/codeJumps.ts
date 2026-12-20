export type Place = { path: string; line: number; endLine: number };
export type Stack = { back: Place[]; forward: Place[] };
export type Direction = keyof Stack;
export const emptyStack: Stack = { back: [], forward: [] };

export const samePlace = (a: Place, b: Place) =>
  a.path === b.path && a.line === b.line && a.endLine === b.endLine;

type Visit = Place & { jumpRequest: number; jumpLine: number };
export function visit(
  stack: Stack,
  before: Visit | undefined,
  current: Visit,
  direction?: Direction,
): Stack {
  if (!before || samePlace(before, current)) return stack;
  const { path, line, endLine } = before;
  const place = { path, line, endLine };
  if (
    direction &&
    stack[direction][0] &&
    samePlace(current, stack[direction][0])
  ) {
    const other = direction === "back" ? "forward" : "back";
    return {
      ...stack,
      [direction]: stack[direction].slice(1),
      [other]: [place, ...stack[other]].slice(0, 80),
    };
  }
  if (
    before.path === current.path &&
    !(
      current.jumpLine &&
      (before.jumpRequest !== current.jumpRequest ||
        before.jumpLine !== current.jumpLine)
    )
  )
    return stack;
  return { back: [place, ...stack.back].slice(0, 80), forward: [] };
}
