// Match Pi's session ID contract while keeping the ID a single safe path component.
export const isValidSessionId = (id: unknown): id is string =>
  typeof id === "string" && /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(id);
