export function mockPerformanceClock(nowMs: number, timeOriginMs = 0): jasmine.Spy<typeof performance.now> {
  spyOnProperty(performance, 'timeOrigin').and.returnValue(timeOriginMs);
  return spyOn(performance, 'now').and.returnValue(nowMs);
}
