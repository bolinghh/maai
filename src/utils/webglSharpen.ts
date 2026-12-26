import type { SharpenOptions } from './sharpenCore'

export interface PixelCropRegion {
  x: number
  y: number
  width: number
  height: number
}

const VERT_SRC = `#version 300 es
const vec2 POS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2( 3.0, -1.0),
  vec2(-1.0,  3.0)
);
void main() {
  gl_Position = vec4(POS[gl_VertexID], 0.0, 1.0);
}
`

// Pass 1: exact border-clamped horizontal box blur matching sharpenCore.ts
const FRAG_HBLUR_SRC = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform int u_radius;
uniform ivec2 u_offset;
uniform ivec2 u_viewSize;
out vec4 outColor;

void main() {
  ivec2 local = ivec2(gl_FragCoord.xy);
  int x0 = max(0, local.x - u_radius);
  int x1 = min(u_viewSize.x - 1, local.x + u_radius);
  vec3 sum = vec3(0.0);
  for (int x = x0; x <= x1; x++) {
    sum += texelFetch(u_src, u_offset + ivec2(x, local.y), 0).rgb;
  }
  float inv = 1.0 / float(x1 - x0 + 1);
  vec4 center = texelFetch(u_src, u_offset + local, 0);
  outColor = vec4(sum * inv, center.a);
}
`

// Pass 2: vertical box blur + signed-threshold USM matching sharpenCore.ts
const FRAG_VUSM_SRC = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform sampler2D u_hblur;
uniform int u_radius;
uniform float u_strength;
uniform float u_threshold;
uniform ivec2 u_offset;
uniform ivec2 u_viewSize;
out vec4 outColor;

void main() {
  ivec2 local = ivec2(gl_FragCoord.xy);
  vec4 orig = texelFetch(u_src, u_offset + local, 0);
  if (orig.a == 0.0) {
    outColor = vec4(orig.rgb, 0.0);
    return;
  }
  int y0 = max(0, local.y - u_radius);
  int y1 = min(u_viewSize.y - 1, local.y + u_radius);
  vec3 sum = vec3(0.0);
  for (int y = y0; y <= y1; y++) {
    sum += texelFetch(u_hblur, ivec2(local.x, y), 0).rgb;
  }
  vec3 blur = sum / float(y1 - y0 + 1);
  vec3 diff = orig.rgb - blur;
  vec3 mask = step(vec3(u_threshold), abs(diff) - vec3(1e-5));
  vec3 sharpened = clamp(orig.rgb + diff * u_strength * mask, 0.0, 1.0);
  outColor = vec4(sharpened, orig.a);
}
`

interface GlPipeline {
  canvas: HTMLCanvasElement
  gl: WebGL2RenderingContext
  vao: WebGLVertexArrayObject
  progH: WebGLProgram
  progV: WebGLProgram
  srcTex: WebGLTexture
  fboTex: WebGLTexture
  fbo: WebGLFramebuffer
  fboW: number
  fboH: number
  maxTexSize: number
  uH: {
    src: WebGLUniformLocation | null
    radius: WebGLUniformLocation | null
    offset: WebGLUniformLocation | null
    viewSize: WebGLUniformLocation | null
  }
  uV: {
    src: WebGLUniformLocation | null
    hblur: WebGLUniformLocation | null
    radius: WebGLUniformLocation | null
    strength: WebGLUniformLocation | null
    threshold: WebGLUniformLocation | null
    offset: WebGLUniformLocation | null
    viewSize: WebGLUniformLocation | null
  }
}

let pipeline: GlPipeline | null = null
let glUnsupported = false
let idleReleaseTimer: number | undefined

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const shader = gl.createShader(type)
  if (!shader) throw new Error('WebGL2 createShader failed')
  gl.shaderSource(shader, src)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) || 'compile error'
    gl.deleteShader(shader)
    throw new Error(info)
  }
  return shader
}

function linkProgram(gl: WebGL2RenderingContext, vs: WebGLShader, fs: WebGLShader): WebGLProgram {
  const prog = gl.createProgram()
  if (!prog) throw new Error('WebGL2 createProgram failed')
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  gl.linkProgram(prog)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) || 'link error'
    gl.deleteProgram(prog)
    throw new Error(info)
  }
  return prog
}

function createTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const tex = gl.createTexture()
  if (!tex) throw new Error('WebGL2 createTexture failed')
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  return tex
}

function getPipeline(): GlPipeline | null {
  if (glUnsupported || typeof document === 'undefined') return null
  if (pipeline) {
    if (!pipeline.gl.isContextLost()) return pipeline
    pipeline = null
  }
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
    })
    if (!gl) {
      glUnsupported = true
      return null
    }
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault()
      pipeline = null
    })
    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC)
    const fsH = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_HBLUR_SRC)
    const fsV = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_VUSM_SRC)
    const progH = linkProgram(gl, vs, fsH)
    const progV = linkProgram(gl, vs, fsV)
    gl.deleteShader(vs)
    gl.deleteShader(fsH)
    gl.deleteShader(fsV)

    const vao = gl.createVertexArray()
    const fbo = gl.createFramebuffer()
    if (!vao || !fbo) throw new Error('WebGL2 buffer allocation failed')
    const srcTex = createTexture(gl)
    const fboTex = createTexture(gl)

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, fboTex, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)

    pipeline = {
      canvas,
      gl,
      vao,
      progH,
      progV,
      srcTex,
      fboTex,
      fbo,
      fboW: 0,
      fboH: 0,
      maxTexSize: (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) || 4096,
      uH: {
        src: gl.getUniformLocation(progH, 'u_src'),
        radius: gl.getUniformLocation(progH, 'u_radius'),
        offset: gl.getUniformLocation(progH, 'u_offset'),
        viewSize: gl.getUniformLocation(progH, 'u_viewSize'),
      },
      uV: {
        src: gl.getUniformLocation(progV, 'u_src'),
        hblur: gl.getUniformLocation(progV, 'u_hblur'),
        radius: gl.getUniformLocation(progV, 'u_radius'),
        strength: gl.getUniformLocation(progV, 'u_strength'),
        threshold: gl.getUniformLocation(progV, 'u_threshold'),
        offset: gl.getUniformLocation(progV, 'u_offset'),
        viewSize: gl.getUniformLocation(progV, 'u_viewSize'),
      },
    }
    return pipeline
  } catch {
    glUnsupported = true
    pipeline = null
    return null
  }
}

function scheduleScratchTrim() {
  if (typeof window === 'undefined') return
  window.clearTimeout(idleReleaseTimer)
  idleReleaseTimer = window.setTimeout(() => {
    if (!pipeline || pipeline.gl.isContextLost()) return
    const { gl, srcTex, fboTex, canvas } = pipeline
    gl.bindTexture(gl.TEXTURE_2D, srcTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.bindTexture(gl.TEXTURE_2D, fboTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    pipeline.fboW = 1
    pipeline.fboH = 1
    canvas.width = 1
    canvas.height = 1
  }, 4000)
}

function sourceDimensions(source: TexImageSource): { w: number; h: number } {
  if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement) {
    return { w: source.naturalWidth, h: source.naturalHeight }
  }
  if (typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement) {
    return { w: source.videoWidth, h: source.videoHeight }
  }
  return { w: (source as { width: number }).width, h: (source as { height: number }).height }
}

/**
 * Runs 2-pass thresholded USM on the shared singleton WebGL2 context and blits directly
 * into `targetCanvas` (GPU-to-GPU copy in Chromium, zero PNG/Blob encoding, 1 active WebGL context).
 * Returns `true` on GPU success or `false` when WebGL2 is unavailable / texture exceeds hardware limit.
 */
export function renderWebGLSharpenToCanvas(
  source: TexImageSource & CanvasImageSource,
  targetCanvas: HTMLCanvasElement,
  opts: SharpenOptions,
  crop?: PixelCropRegion | null,
): boolean {
  const p = getPipeline()
  if (!p) return false
  const { w: srcW, h: srcH } = sourceDimensions(source)
  if (srcW <= 0 || srcH <= 0 || srcW > p.maxTexSize || srcH > p.maxTexSize) return false

  const viewX = crop ? Math.max(0, Math.min(srcW - 1, Math.round(crop.x))) : 0
  const viewYTop = crop ? Math.max(0, Math.min(srcH - 1, Math.round(crop.y))) : 0
  const viewW = crop ? Math.max(1, Math.min(srcW - viewX, Math.round(crop.width))) : srcW
  const viewH = crop ? Math.max(1, Math.min(srcH - viewYTop, Math.round(crop.height))) : srcH
  // With UNPACK_FLIP_Y_WEBGL=true, y=0 in texture is image bottom.
  const viewYGl = srcH - (viewYTop + viewH)

  const { gl, canvas: glCanvas } = p
  try {
    if (glCanvas.width !== viewW || glCanvas.height !== viewH) {
      glCanvas.width = viewW
      glCanvas.height = viewH
    }
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, p.srcTex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)

    if (p.fboW !== viewW || p.fboH !== viewH) {
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, p.fboTex)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, viewW, viewH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      p.fboW = viewW
      p.fboH = viewH
    }

    const radius = Math.max(1, Math.min(8, Math.round(opts.radius)))
    const strength = Math.max(0, opts.strength)
    const threshold = Math.max(0, opts.threshold) / 255

    gl.bindVertexArray(p.vao)

    // Pass 1: horizontal box blur -> FBO
    gl.bindFramebuffer(gl.FRAMEBUFFER, p.fbo)
    gl.viewport(0, 0, viewW, viewH)
    gl.useProgram(p.progH)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, p.srcTex)
    gl.uniform1i(p.uH.src, 0)
    gl.uniform1i(p.uH.radius, radius)
    gl.uniform2i(p.uH.offset, viewX, viewYGl)
    gl.uniform2i(p.uH.viewSize, viewW, viewH)
    gl.drawArrays(gl.TRIANGLES, 0, 3)

    // Pass 2: vertical box blur + USM -> glCanvas default framebuffer
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, viewW, viewH)
    gl.useProgram(p.progV)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, p.srcTex)
    gl.uniform1i(p.uV.src, 0)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, p.fboTex)
    gl.uniform1i(p.uV.hblur, 1)
    gl.uniform1i(p.uV.radius, radius)
    gl.uniform1f(p.uV.strength, strength)
    gl.uniform1f(p.uV.threshold, threshold)
    gl.uniform2i(p.uV.offset, viewX, viewYGl)
    gl.uniform2i(p.uV.viewSize, viewW, viewH)
    gl.drawArrays(gl.TRIANGLES, 0, 3)

    if (targetCanvas.width !== viewW) targetCanvas.width = viewW
    if (targetCanvas.height !== viewH) targetCanvas.height = viewH
    const dstCtx = targetCanvas.getContext('2d')
    if (!dstCtx) return false
    dstCtx.clearRect(0, 0, viewW, viewH)
    dstCtx.drawImage(glCanvas, 0, 0)
    scheduleScratchTrim()
    return true
  } catch {
    return false
  }
}
