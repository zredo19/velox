/* tslint:disable */
/* eslint-disable */
/**
 * The `ReadableStreamType` enum.
 *
 * *This API requires the following crate features to be activated: `ReadableStreamType`*
 */

export type ReadableStreamType = "bytes";

export class IntoUnderlyingByteSource {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    cancel(): void;
    pull(controller: ReadableByteStreamController): Promise<any>;
    start(controller: ReadableByteStreamController): void;
    readonly autoAllocateChunkSize: number;
    readonly type: ReadableStreamType;
}

export class IntoUnderlyingSink {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    abort(reason: any): Promise<any>;
    close(): Promise<any>;
    write(chunk: any): Promise<any>;
}

export class IntoUnderlyingSource {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    cancel(): void;
    pull(controller: ReadableStreamDefaultController): Promise<any>;
}

/**
 * Browser-side iroh endpoint managing outbound connections to a Velox desktop host.
 */
export class VeloxIrohClient {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Gracefully closes the underlying iroh endpoint and any active connections.
     */
    close(): Promise<void>;
    /**
     * Connects to a Velox desktop PC by `EndpointId` (and optional home `relayUrl` hint)
     * over ALPN `velox/mobile/1` and opens one bidirectional framed JSON stream.
     */
    connect(pc_endpoint_id: string, relay_url?: string | null): Promise<VeloxIrohStream>;
    /**
     * Creates and binds an iroh endpoint backed by n0 relays and HTTPS pkarr lookup.
     *
     * If `secret_key_hex` is omitted or blank, a fresh Ed25519 keypair is generated.
     * Call `secretKeyHex()` to persist the key across reloads in `localStorage`.
     */
    static create(secret_key_hex?: string | null): Promise<VeloxIrohClient>;
    /**
     * Returns this client's public `EndpointId` string.
     */
    endpointId(): string;
    /**
     * Returns this client's 64-character lowercase hex Ed25519 secret key.
     */
    secretKeyHex(): string;
}

/**
 * Framed bidirectional JSON stream over a single iroh QUIC connection.
 *
 * `send`, `recv`, and `close` all take `&self` with independent send/recv locks so
 * JavaScript callers can concurrently await `recv()` while calling `send()` or `close()`.
 */
export class VeloxIrohStream {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Closes the underlying QUIC connection immediately.
     */
    close(): void;
    /**
     * Receives the next length-prefixed JSON frame (up to 4 MiB).
     *
     * Resolves to `undefined` (`None`) on clean stream EOF or local `close()`.
     * Closes the underlying connection if the peer sends an out-of-range or malformed frame.
     */
    recv(): Promise<string | undefined>;
    /**
     * Sends one UTF-8 JSON message prefixed with its 4-byte big-endian length.
     *
     * Rejects empty, invalid JSON, or payloads larger than 64 KiB before writing.
     */
    send(json: string): Promise<void>;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_intounderlyingbytesource_free: (a: number, b: number) => void;
    readonly __wbg_intounderlyingsink_free: (a: number, b: number) => void;
    readonly __wbg_intounderlyingsource_free: (a: number, b: number) => void;
    readonly __wbg_veloxirohclient_free: (a: number, b: number) => void;
    readonly __wbg_veloxirohstream_free: (a: number, b: number) => void;
    readonly intounderlyingbytesource_autoAllocateChunkSize: (a: number) => number;
    readonly intounderlyingbytesource_cancel: (a: number) => void;
    readonly intounderlyingbytesource_pull: (a: number, b: any) => any;
    readonly intounderlyingbytesource_start: (a: number, b: any) => void;
    readonly intounderlyingbytesource_type: (a: number) => number;
    readonly intounderlyingsink_abort: (a: number, b: any) => any;
    readonly intounderlyingsink_close: (a: number) => any;
    readonly intounderlyingsink_write: (a: number, b: any) => any;
    readonly intounderlyingsource_cancel: (a: number) => void;
    readonly intounderlyingsource_pull: (a: number, b: any) => any;
    readonly veloxirohclient_close: (a: number) => any;
    readonly veloxirohclient_connect: (a: number, b: number, c: number, d: number, e: number) => any;
    readonly veloxirohclient_create: (a: number, b: number) => any;
    readonly veloxirohclient_endpointId: (a: number) => [number, number];
    readonly veloxirohclient_secretKeyHex: (a: number) => [number, number];
    readonly veloxirohstream_close: (a: number) => void;
    readonly veloxirohstream_recv: (a: number) => any;
    readonly veloxirohstream_send: (a: number, b: number, c: number) => any;
    readonly ring_core_0_17_14__bn_mul_mont: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly wasm_bindgen_9a45dd5869c46998___convert__closures_____invoke___js_sys_1b73873aa805a68e___Function_fn_wasm_bindgen_9a45dd5869c46998___JsValue_____wasm_bindgen_9a45dd5869c46998___sys__Undefined___js_sys_1b73873aa805a68e___Function_fn_wasm_bindgen_9a45dd5869c46998___JsValue_____wasm_bindgen_9a45dd5869c46998___sys__Undefined_______true_: (a: number, b: number, c: any, d: any) => void;
    readonly wasm_bindgen_9a45dd5869c46998___convert__closures_____invoke___wasm_bindgen_9a45dd5869c46998___JsValue__core_d941ad8722425d2e___result__Result_____wasm_bindgen_9a45dd5869c46998___JsError___true_: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_9a45dd5869c46998___convert__closures_____invoke___wasm_bindgen_9a45dd5869c46998___JsValue______true_: (a: number, b: number, c: any) => void;
    readonly wasm_bindgen_9a45dd5869c46998___convert__closures_____invoke___web_sys_d34a1b210d35d519___features__gen_CloseEvent__CloseEvent______true_: (a: number, b: number, c: any) => void;
    readonly wasm_bindgen_9a45dd5869c46998___convert__closures_____invoke___web_sys_d34a1b210d35d519___features__gen_MessageEvent__MessageEvent______true_: (a: number, b: number, c: any) => void;
    readonly wasm_bindgen_9a45dd5869c46998___convert__closures_____invoke_______true_: (a: number, b: number) => void;
    readonly wasm_bindgen_9a45dd5869c46998___convert__closures_____invoke_______true__1_: (a: number, b: number) => void;
    readonly wasm_bindgen_9a45dd5869c46998___convert__closures_____invoke_______true__2_: (a: number, b: number) => void;
    readonly wasm_bindgen_9a45dd5869c46998___convert__closures_____invoke_______true__3_: (a: number, b: number) => void;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_destroy_closure: (a: number, b: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
