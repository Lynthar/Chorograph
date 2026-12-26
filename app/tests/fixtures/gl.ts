/* WebGL2 上下文的替身：常量取自己的名字，没写明的方法什么都不做。编不编得过由 ok 拨；over 换掉其中几个方法。 */
export function fakeGL(ok: () => boolean = () => true, over: Record<string, unknown> = {}): WebGL2RenderingContext {
  const noop = (): undefined => undefined;
  const own: Record<string, unknown> = {
    getExtension: (n: string) => n === "KHR_parallel_shader_compile" ? { COMPLETION_STATUS_KHR: "DONE" } : null,
    getProgramParameter: (_: unknown, k: string) => k === "DONE" || ok(), getShaderParameter: () => true, getProgramInfoLog: () => "", getShaderInfoLog: () => "",
    getParameter: () => 8192, isContextLost: () => false, createShader: () => ({}), createProgram: () => ({}), createTexture: () => ({}), ...over
  };
  return new Proxy(own, { get: (o, k) => typeof k !== "string" ? undefined : k in o ? o[k] : /^[A-Z][A-Z0-9_]*$/.test(k) ? k : noop }) as unknown as WebGL2RenderingContext;
}
