/**
 * The clock the services read when they ask "is this kitchen open".
 *
 * Open hours are a fact about the restaurant in IST, but the question still needs
 * a "now". The running app reads the real clock - a customer at 07:00 is told the
 * kitchens open at 10:00, because that is true. The tests pin one instant inside
 * opening hours so a suite run before 10:00 grades the code, not the hour.
 */
let read = () => new Date();

export function now() {
  return read();
}

export function setClock(fn) {
  read = typeof fn === 'function' ? fn : () => new Date();
}
