export function isId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
}

export function isMessage(value) {
  return typeof value === 'string' && value.trim().length > 0 &&
    new TextEncoder().encode(value).length <= 2048 &&
    !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value);
}
