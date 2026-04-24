/**
 * ts-opcode-registry
 *
 * Type-safe opcode registry with reverse lookup, validation, middleware,
 * and handler dispatch for protocols, IPC, and message routing.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A numeric or string opcode identifier. */
export type Opcode = number | string;

/** Metadata attached to a registered opcode entry. */
export interface OpcodeMeta {
  /** Human-readable name for this opcode. */
  name: string;
  /** Optional description. */
  description?: string;
  /** Optional category for grouping. */
  category?: string;
  /** Optional arbitrary extra data. */
  extras?: Record<string, unknown>;
}

/** A fully registered opcode entry. */
export interface OpcodeEntry {
  opcode: Opcode;
  meta: OpcodeMeta;
  handler: OpcodeHandler;
}

/** Handler function invoked when an opcode is dispatched. */
export type OpcodeHandler<TPayload = unknown> = (
  payload: TPayload,
  context: DispatchContext,
) => unknown;

/** Context provided to every handler and middleware during dispatch. */
export interface DispatchContext {
  /** The opcode being dispatched. */
  opcode: Opcode;
  /** Timestamp of dispatch (Date.now()). */
  timestamp: number;
  /** Registry reference for lookups inside handlers. */
  registry: OpcodeRegistry;
}

/** Middleware function that can intercept, modify, or short-circuit dispatch. */
export type Middleware = (
  payload: unknown,
  context: DispatchContext,
  next: (payload: unknown) => unknown,
) => unknown;

/** Options for creating a new registry. */
export interface RegistryOptions {
  /** If true, throws when dispatching an unregistered opcode. Default: true. */
  strict?: boolean;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class OpcodeAlreadyRegisteredError extends Error {
  constructor(opcode: Opcode) {
    super(`Opcode "${opcode}" is already registered`);
    this.name = 'OpcodeAlreadyRegisteredError';
  }
}

export class OpcodeNotFoundError extends Error {
  constructor(opcode: Opcode) {
    super(`Opcode "${opcode}" not found in registry`);
    this.name = 'OpcodeNotFoundError';
  }
}

export class HandlerDispatchError extends Error {
  public readonly cause: unknown;
  constructor(opcode: Opcode, cause: unknown) {
    super(`Handler for opcode "${opcode}" threw: ${cause}`);
    this.name = 'HandlerDispatchError';
    this.cause = cause;
  }
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

export class OpcodeRegistry {
  private readonly entries = new Map<Opcode, OpcodeEntry>();
  private readonly nameIndex = new Map<string, Opcode>();
  private readonly middlewares: Middleware[] = [];
  private readonly strict: boolean;

  constructor(options: RegistryOptions = {}) {
    this.strict = options.strict !== false;
  }

  // ---- Registration ----

  /**
   * Register an opcode with metadata and a handler.
   * @throws {OpcodeAlreadyRegisteredError} if the opcode is already registered.
   */
  register<TPayload = unknown>(
    opcode: Opcode,
    meta: OpcodeMeta,
    handler: OpcodeHandler<TPayload>,
  ): this {
    if (this.entries.has(opcode)) {
      throw new OpcodeAlreadyRegisteredError(opcode);
    }
    if (this.nameIndex.has(meta.name)) {
      throw new OpcodeAlreadyRegisteredError(meta.name);
    }
    this.entries.set(opcode, { opcode, meta, handler: handler as OpcodeHandler });
    this.nameIndex.set(meta.name, opcode);
    return this;
  }

  /**
   * Unregister an opcode. Returns true if it existed and was removed.
   */
  unregister(opcode: Opcode): boolean {
    const entry = this.entries.get(opcode);
    if (!entry) return false;
    this.nameIndex.delete(entry.meta.name);
    this.entries.delete(opcode);
    return true;
  }

  // ---- Lookup ----

  /** Check if an opcode is registered. */
  has(opcode: Opcode): boolean {
    return this.entries.has(opcode);
  }

  /** Look up an opcode by its human-readable name. */
  getByName(name: string): Opcode | undefined {
    return this.nameIndex.get(name);
  }

  /** Get the full entry for an opcode. */
  get(opcode: Opcode): OpcodeEntry | undefined {
    return this.entries.get(opcode);
  }

  /** Get metadata for an opcode. */
  getMeta(opcode: Opcode): OpcodeMeta | undefined {
    return this.entries.get(opcode)?.meta;
  }

  /** Get the handler for an opcode. */
  getHandler(opcode: Opcode): OpcodeHandler | undefined {
    return this.entries.get(opcode)?.handler;
  }

  /** Get all registered opcodes. */
  opcodes(): Opcode[] {
    return [...this.entries.keys()];
  }

  /** Get all entries. */
  all(): OpcodeEntry[] {
    return [...this.entries.values()];
  }

  /** Get entries filtered by category. */
  byCategory(category: string): OpcodeEntry[] {
    return this.all().filter(
      (e) => e.meta.category === category,
    );
  }

  /** Number of registered opcodes. */
  get size(): number {
    return this.entries.size;
  }

  // ---- Middleware ----

  /** Add middleware. Middlewares run in FIFO order. */
  use(middleware: Middleware): this {
    this.middlewares.push(middleware);
    return this;
  }

  /** Remove all middlewares. */
  clearMiddlewares(): this {
    this.middlewares.length = 0;
    return this;
  }

  // ---- Dispatch ----

  /**
   * Dispatch a payload to the handler registered for `opcode`.
   *
   * In strict mode (default), throws OpcodeNotFoundError for unknown opcodes.
   * In non-strict mode, returns `undefined` for unknown opcodes.
   *
   * Middlewares are applied in FIFO order before the handler executes.
   */
  dispatch<TPayload = unknown>(opcode: Opcode, payload: TPayload): unknown {
    const entry = this.entries.get(opcode);

    if (!entry) {
      if (this.strict) throw new OpcodeNotFoundError(opcode);
      return undefined;
    }

    const context: DispatchContext = {
      opcode,
      timestamp: Date.now(),
      registry: this,
    };

    // Build the middleware chain from the end (handler) to the start.
    const finalHandler: Middleware = (p, _ctx, _next) => {
      try {
        return entry.handler(p, context);
      } catch (err) {
        throw new HandlerDispatchError(opcode, err);
      }
    };

    const chain = this.middlewares.reduceRight<Middleware>(
      (next, mw) => (p, ctx, _n) => mw(p, ctx, next as (payload: unknown) => unknown),
      finalHandler,
    );

    // Invoke the chain; the terminal middleware ignores its _next param.
    return chain(payload, context, () => undefined);
  }

  // ---- Utility ----

  /** Validate that every opcode in the list is registered. */
  validate(opcodeList: Opcode[]): OpcodeNotFoundError[] {
    const errors: OpcodeNotFoundError[] = [];
    for (const op of opcodeList) {
      if (!this.entries.has(op)) {
        errors.push(new OpcodeNotFoundError(op));
      }
    }
    return errors;
  }

  /** Clear all registered opcodes and middleware. */
  clear(): void {
    this.entries.clear();
    this.nameIndex.clear();
    this.middlewares.length = 0;
  }
}
