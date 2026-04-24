import {
  OpcodeRegistry,
  OpcodeNotFoundError,
  OpcodeAlreadyRegisteredError,
  HandlerDispatchError,
  type Opcode,
  type Middleware,
} from './index';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRegistry() {
  return new OpcodeRegistry()
    .register(0x01, { name: 'PING' }, () => 'pong')
    .register(0x02, { name: 'ECHO', description: 'Echo payload' }, (p: string) => p)
    .register(0x03, { name: 'ADD', category: 'math' }, ({ a, b }: { a: number; b: number }) => a + b)
    .register('EVENT_READY', { name: 'READY', category: 'events' }, () => 'ready');
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

describe('OpcodeRegistry – registration', () => {
  it('registers opcodes and reports size', () => {
    const r = makeRegistry();
    expect(r.size).toBe(4);
  });

  it('throws on duplicate opcode', () => {
    const r = new OpcodeRegistry();
    r.register(1, { name: 'A' }, () => {});
    expect(() => r.register(1, { name: 'B' }, () => {})).toThrow(OpcodeAlreadyRegisteredError);
  });

  it('throws on duplicate name', () => {
    const r = new OpcodeRegistry();
    r.register(1, { name: 'A' }, () => {});
    expect(() => r.register(2, { name: 'A' }, () => {})).toThrow(OpcodeAlreadyRegisteredError);
  });

  it('unregisters an opcode and returns true', () => {
    const r = makeRegistry();
    expect(r.unregister(0x01)).toBe(true);
    expect(r.has(0x01)).toBe(false);
    expect(r.size).toBe(3);
  });

  it('unregister returns false for unknown opcode', () => {
    const r = makeRegistry();
    expect(r.unregister(0xff)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

describe('OpcodeRegistry – lookup', () => {
  it('has() returns true for registered opcodes', () => {
    const r = makeRegistry();
    expect(r.has(0x01)).toBe(true);
    expect(r.has(0x99)).toBe(false);
  });

  it('getByName() resolves opcode by name', () => {
    const r = makeRegistry();
    expect(r.getByName('PING')).toBe(0x01);
    expect(r.getByName('UNKNOWN')).toBeUndefined();
  });

  it('get() returns full entry', () => {
    const r = makeRegistry();
    const entry = r.get(0x02);
    expect(entry?.meta.name).toBe('ECHO');
    expect(entry?.meta.description).toBe('Echo payload');
  });

  it('getMeta() returns metadata only', () => {
    const r = makeRegistry();
    expect(r.getMeta(0x03)?.category).toBe('math');
  });

  it('getHandler() returns handler function', () => {
    const r = makeRegistry();
    const handler = r.getHandler(0x01);
    expect(typeof handler).toBe('function');
  });

  it('opcodes() returns all opcodes', () => {
    const r = makeRegistry();
    const ops = r.opcodes();
    expect(ops).toHaveLength(4);
    expect(ops).toContain(0x01);
    expect(ops).toContain('EVENT_READY');
  });

  it('byCategory() filters entries', () => {
    const r = makeRegistry();
    const math = r.byCategory('math');
    expect(math).toHaveLength(1);
    expect(math[0]!.opcode).toBe(0x03);
  });
});

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

describe('OpcodeRegistry – dispatch', () => {
  it('dispatches to correct handler', () => {
    const r = makeRegistry();
    expect(r.dispatch(0x01, null)).toBe('pong');
    expect(r.dispatch(0x02, 'hello')).toBe('hello');
    expect(r.dispatch(0x03, { a: 2, b: 3 })).toBe(5);
  });

  it('dispatches string opcodes', () => {
    const r = makeRegistry();
    expect(r.dispatch('EVENT_READY', null)).toBe('ready');
  });

  it('throws OpcodeNotFoundError in strict mode for unknown opcode', () => {
    const r = makeRegistry();
    expect(() => r.dispatch(0xff, null)).toThrow(OpcodeNotFoundError);
  });

  it('returns undefined in non-strict mode for unknown opcode', () => {
    const r = new OpcodeRegistry({ strict: false });
    expect(r.dispatch(0xff, null)).toBeUndefined();
  });

  it('wraps handler errors in HandlerDispatchError', () => {
    const r = new OpcodeRegistry();
    r.register(0x10, { name: 'FAIL' }, () => {
      throw new Error('boom');
    });
    expect(() => r.dispatch(0x10, null)).toThrow(HandlerDispatchError);
  });

  it('provides correct context to handlers', () => {
    const r = new OpcodeRegistry();
    let capturedOpcode: Opcode | undefined;
    let capturedTimestamp: number | undefined;
    r.register(0x20, { name: 'CTX' }, (_p, ctx) => {
      capturedOpcode = ctx.opcode;
      capturedTimestamp = ctx.timestamp;
      return 'ok';
    });
    const before = Date.now();
    r.dispatch(0x20, null);
    const after = Date.now();
    expect(capturedOpcode).toBe(0x20);
    expect(capturedTimestamp!).toBeGreaterThanOrEqual(before);
    expect(capturedTimestamp!).toBeLessThanOrEqual(after);
  });
});

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

describe('OpcodeRegistry – middleware', () => {
  it('runs middleware in FIFO order', () => {
    const r = new OpcodeRegistry();
    const order: string[] = [];

    r.use((_p, _ctx, next) => {
      order.push('mw1');
      return next(_p);
    });
    r.use((_p, _ctx, next) => {
      order.push('mw2');
      return next(_p);
    });

    r.register(0x01, { name: 'TEST' }, () => {
      order.push('handler');
      return 'done';
    });

    r.dispatch(0x01, null);
    expect(order).toEqual(['mw1', 'mw2', 'handler']);
  });

  it('allows middleware to modify payload', () => {
    const r = new OpcodeRegistry();
    r.use((p, _ctx, next) => next({ value: (p as { value: number }).value * 2 }));
    r.register(0x01, { name: 'DOUBLE' }, (p: { value: number }) => p.value);
    expect(r.dispatch(0x01, { value: 5 })).toBe(10);
  });

  it('allows middleware to short-circuit', () => {
    const r = new OpcodeRegistry();
    r.use((_p, _ctx, _next) => 'intercepted');
    r.register(0x01, { name: 'NEVER' }, () => 'unreachable');
    expect(r.dispatch(0x01, null)).toBe('intercepted');
  });

  it('clearMiddlewares removes all middleware', () => {
    const r = new OpcodeRegistry();
    let called = false;
    r.use(() => { called = true; return undefined; });
    r.clearMiddlewares();
    r.register(0x01, { name: 'A' }, () => 'ok');
    r.dispatch(0x01, null);
    expect(called).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Validate
// ---------------------------------------------------------------------------

describe('OpcodeRegistry – validate', () => {
  it('returns empty array for all-valid opcodes', () => {
    const r = makeRegistry();
    expect(r.validate([0x01, 0x02])).toEqual([]);
  });

  it('returns errors for invalid opcodes', () => {
    const r = makeRegistry();
    const errors = r.validate([0x01, 0xfe, 0xff]);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toBeInstanceOf(OpcodeNotFoundError);
  });
});

// ---------------------------------------------------------------------------
// Clear
// ---------------------------------------------------------------------------

describe('OpcodeRegistry – clear', () => {
  it('clears everything', () => {
    const r = makeRegistry();
    r.use(() => 'mw');
    r.clear();
    expect(r.size).toBe(0);
    expect(r.opcodes()).toEqual([]);
  });
});
