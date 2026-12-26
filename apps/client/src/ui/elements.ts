/** Looks an element up and makes sure it is of the expected kind. */
export function requireElement<T extends HTMLElement>(
  id: string,
  type: abstract new (...parameters: never[]) => T
): T {
  const element = document.getElementById(id);
  if (!(element instanceof type)) {
    throw new TypeError(`#${id} is missing or not a ${type.name}.`);
  }
  return element;
}
