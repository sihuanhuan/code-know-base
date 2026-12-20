import type { Todo } from "../server/types.ts";

export function acceptedTime(todo: Todo): string | null {
  if (todo.acceptedAt !== undefined) return todo.acceptedAt;
  // Legacy imports called now() twice. Allow clock skew at creation, but
  // preserve a later manual edit or work already started as acceptance.
  if (
    todo.status === "in_progress" ||
    todo.status === "resolved" ||
    (todo.status === "open" &&
      Date.parse(todo.updatedAt) - Date.parse(todo.createdAt) > 1000)
  )
    return todo.updatedAt;
  return null;
}

export function isCandidate(todo: Todo): boolean {
  return (
    todo.status === "open" &&
    (todo.source === "source-comment" || todo.source === "dsh") &&
    !acceptedTime(todo)
  );
}

export function isActiveTodo(todo: Todo): boolean {
  return (
    todo.status === "in_progress" ||
    (todo.status === "open" && !isCandidate(todo))
  );
}
