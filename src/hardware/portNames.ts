// Firmware pads use PC05, while KiCad symbols often use PC5. Normalize only
// whole port names, never pad numbers, net names or functions such as PWM_2L.
export function hardwarePortName(name: string): string {
  return name.trim().toUpperCase().replace(/^(P[A-Z])0+(\d+)$/, "$1$2");
}

export function pinHasPort(pinName: string | undefined, port: string): boolean {
  const expected = hardwarePortName(port);
  return !!expected && !!pinName?.split(/[^A-Za-z0-9]+/).some(name => hardwarePortName(name) === expected);
}
