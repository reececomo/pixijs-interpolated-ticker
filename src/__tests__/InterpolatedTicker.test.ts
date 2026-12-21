/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { InterpolatedTicker } from "../InterpolatedTicker";
import { Container } from "pixi.js";

// ---- Test doubles ----
let now = 0;
(globalThis as any).performance = { now: () => now };

let rafId = 1;
let rafCb: FrameRequestCallback | null = null;
(globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) =>
{
  rafId++;
  rafCb = cb;
  return rafId;
};
(globalThis as any).cancelAnimationFrame = (id: number) =>
{
  if (id === rafId) rafCb = null;
};

// Mock fpsCounter to just call onChange immediately
jest.mock("../fps", () => ({
  fpsCounter: (opts: { onChange: (fps: number) => void }) =>
  {
    return (elapsedMs: number) =>
    {
      const fps = 1000 / (elapsedMs || 1);
      opts.onChange(fps);
    };
  }
}));

// Mock ContainerInterpolator
const capture = jest.fn();
const lerp = jest.fn();
const unlerp = jest.fn();
jest.mock("../ContainerInterpolator", () =>
{
  return {
    ContainerInterpolator: jest.fn().mockImplementation(() => ({
      capture,
      lerp,
      unlerp,
    }))
  };
});

// ---- Tests ----
describe("InterpolatedTicker", () =>
{
  let renderer: { render: jest.Mock };
  let stage: Container;
  let ticker: InterpolatedTicker;

  beforeEach(() =>
  {
    renderer = { render: jest.fn() };
    stage = new Container();
    ticker = new InterpolatedTicker({ renderer, stage });
    capture.mockClear();
    lerp.mockClear();
    unlerp.mockClear();
    renderer.render.mockClear();
    now = 0;
  });

  function step(ms: number)
  {
    now += ms;
    if (rafCb) rafCb(now);
  }

  test("starts and stops", () =>
  {
    expect(ticker.started).toBe(false);
    ticker.start({ update: jest.fn() });
    expect(ticker.started).toBe(true);
    ticker.stop();
    expect(ticker.started).toBe(false);
  });

  test("calls update on fixed timestep", () =>
  {
    const update = jest.fn();
    ticker.start({ update });
    step(20); // simulate 20 ms elapsed
    expect(update).toHaveBeenCalled();
  });

  test("speed calls update twice as often when speed = 2", () =>
  {
    const update = jest.fn();
    const ticker = new InterpolatedTicker({ renderer, stage });

    ticker.start({ update });

    // tick at normal speed
    step(16.7);
    step(16.7);

    expect(update).toHaveBeenCalledTimes(2);

    // tick at double speed
    ticker.speed = 2;
    step(16.7);
    step(16.7);

    expect(update).toHaveBeenCalledTimes(2 + 4);

    ticker.speed = 0.5;
    step(16.7);
    step(16.7);

    expect(update).toHaveBeenCalledTimes(2 + 4 + 1);
  });

  test("renders frame and calls renderer", () =>
  {
    const update = jest.fn();
    ticker.start({ update });
    step(20);
    expect(renderer.render).toHaveBeenCalledWith(stage);
  });

  test("calls frame callbacks with lerp", () =>
  {
    const began = jest.fn();
    const lerped = jest.fn();
    ticker.interpolation = true;
    ticker.start({
      update: jest.fn(),
      prepareRender: began,
      render: lerped,
    });
    step(20);
    expect(began).toHaveBeenCalled();
    expect(lerped).toHaveBeenCalledWith(expect.any(Number), expect.any(Number));
    expect(capture).toHaveBeenCalled();
    expect(lerp).toHaveBeenCalled();
    expect(unlerp).toHaveBeenCalled();
  });

  test("captures once per frame, before the last update", () =>
  {
    const calls: string[] = [];
    capture.mockImplementation(() => calls.push("capture"));
    ticker.start({ update: () => calls.push("update") });

    step(1000 / 60 * 2.5);

    expect(calls).toEqual(["update", "capture", "update"]);
    capture.mockReset();
  });

  test("skips lerp if interpolation = false", () =>
  {
    ticker.interpolation = false;
    ticker.start({ update: jest.fn() });
    step(20);
    expect(capture).not.toHaveBeenCalled();
    expect(lerp).not.toHaveBeenCalled();
    expect(unlerp).not.toHaveBeenCalled();
  });

  test("renderFPS limits render frequency", () =>
  {
    ticker.renderFPS = 30; // ~33ms
    ticker.start({ update: jest.fn() });

    step(10); // too soon, should skip render
    expect(renderer.render).not.toHaveBeenCalled();

    step(30); // enough elapsed
    expect(renderer.render).toHaveBeenCalled();
  });

  test("passes progress to render hook and interpolator", () =>
  {
    // unsnapped: a 3ms frame would otherwise snap to a third of an update
    const ticker = new InterpolatedTicker({ renderer, stage, fixedDeltaMS: 10, drawLatestWhenInStep: false });
    const update = jest.fn();
    const render = jest.fn();
    ticker.start({ update, render });

    step(15);
    expect(update).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenLastCalledWith(15, 0.5);
    expect(lerp).toHaveBeenLastCalledWith(0.5);

    step(3);
    expect(update).toHaveBeenCalledTimes(1);
    expect(render.mock.lastCall[0]).toBe(3);
    expect(render.mock.lastCall[1]).toBeCloseTo(0.8);
    expect(lerp.mock.lastCall[0]).toBeCloseTo(0.8);
  });

  test("progress is 1 when interpolation = false", () =>
  {
    const ticker = new InterpolatedTicker({ renderer, stage, fixedDeltaMS: 10, interpolation: false });
    const render = jest.fn();
    ticker.start({ update: jest.fn(), render });

    step(15);
    expect(render).toHaveBeenLastCalledWith(15, 1);
    expect(lerp).not.toHaveBeenCalled();
  });

  test("clamps accumulated frame time to maxFrameTimeMS", () =>
  {
    const ticker = new InterpolatedTicker({ renderer, stage, fixedDeltaMS: 10 });
    const update = jest.fn();
    ticker.start({ update });

    step(1000);
    expect(update).toHaveBeenCalledTimes(3);
  });

  test("emits devicefps and fps", () =>
  {
    ticker.renderFPS = 30; // ~33ms

    const deviceSpy = jest.fn();
    const renderSpy = jest.fn();
    ticker.on("devicefps", deviceSpy);
    ticker.on("fps", renderSpy);

    ticker.start({ update: jest.fn() });
    step(16);
    expect(deviceSpy).toHaveBeenCalledWith(expect.any(Number));
    expect(renderSpy).not.toHaveBeenCalledWith(expect.any(Number));
    step(16);
    expect(deviceSpy).toHaveBeenCalledWith(expect.any(Number));
    expect(renderSpy).toHaveBeenCalledWith(expect.any(Number));
  });
});

describe("InterpolatedTicker with a v8 renderer", () =>
{
  const SCREEN = { name: "screen" };
  const BACK_BUFFER = { name: "back-buffer" };

  function createV8Renderer()
  {
    const background = { colorRgba: [0, 0, 0, 1], clearBeforeRender: true };
    const calls: Array<{ options: any; received: any; resolved: any }> = [];

    const renderer = {
      renderPipes: {},
      background,
      useBackBuffer: true,
      calls,
      render: jest.fn((options: any) =>
      {
        const received = { ...options };

        if (!options.target) options.target = SCREEN;
        if (options.target === SCREEN)
        {
          options.clearColor ??= background.colorRgba;
          options.clear ??= background.clearBeforeRender;
        }
        if (!options.transform) options.transform = { of: options.container };
        if (renderer.useBackBuffer && options.target === SCREEN) options.target = BACK_BUFFER;

        calls.push({ options, received, resolved: { ...options } });
      }),
    };

    return renderer;
  }

  let stage: Container;
  let renderer: ReturnType<typeof createV8Renderer>;

  beforeEach(() =>
  {
    now = 0;
    stage = new Container();
    renderer = createV8Renderer();
  });

  function step(ms: number)
  {
    now += ms;
    if (rafCb) rafCb(now);
  }

  test("reuses one render options object across frames", () =>
  {
    new InterpolatedTicker({ renderer, stage }).start({ update: jest.fn() });

    for (let i = 0; i < 1000; i++) step(17);

    expect(renderer.render).toHaveBeenCalledTimes(1000);
    const distinct = new Set(renderer.calls.map(c => c.options));
    expect(distinct.size).toBe(1);

    const [options] = distinct;
    expect(options).not.toBe(stage);
    expect(options.container).toBe(stage);
  });

  test("resets fields written by the renderer before each frame", () =>
  {
    new InterpolatedTicker({ renderer, stage }).start({ update: jest.fn() });

    step(17);
    step(17);
    step(17);

    for (const { received, resolved } of renderer.calls)
    {
      expect(received).toEqual({
        container: stage,
        target: undefined,
        clearColor: undefined,
        clear: undefined,
        transform: undefined,
      });
      expect(resolved).toEqual({
        container: stage,
        target: BACK_BUFFER,
        clearColor: renderer.background.colorRgba,
        clear: true,
        transform: { of: stage },
      });
    }
  });

  test("follows renderer background changes between frames", () =>
  {
    new InterpolatedTicker({ renderer, stage }).start({ update: jest.fn() });

    step(17);
    const red = [1, 0, 0, 1];
    renderer.background.colorRgba = red;
    renderer.background.clearBeforeRender = false;
    step(17);

    expect(renderer.calls[0].resolved.clearColor).toEqual([0, 0, 0, 1]);
    expect(renderer.calls[0].resolved.clear).toBe(true);
    expect(renderer.calls[1].resolved.clearColor).toBe(red);
    expect(renderer.calls[1].resolved.clear).toBe(false);
  });

  test("renders the stage after a restart", () =>
  {
    const ticker = new InterpolatedTicker({ renderer, stage });

    ticker.start({ update: jest.fn() });
    step(17);
    ticker.stop();
    ticker.start({ update: jest.fn() });
    step(17);

    expect(renderer.calls).toHaveLength(2);
    expect(renderer.calls[1].options.container).toBe(stage);
    expect(renderer.calls[1].received.target).toBeUndefined();
  });

  test("keeps options separate per ticker", () =>
  {
    const otherStage = new Container();
    const otherRenderer = createV8Renderer();

    new InterpolatedTicker({ renderer, stage }).start({ update: jest.fn() });
    step(17);
    new InterpolatedTicker({ renderer: otherRenderer, stage: otherStage }).start({ update: jest.fn() });
    step(17);

    expect(renderer.calls[0].options.container).toBe(stage);
    expect(otherRenderer.calls[0].options.container).toBe(otherStage);
    expect(otherRenderer.calls[0].options).not.toBe(renderer.calls[0].options);
  });

  test("passes the stage to renderers without render options support", () =>
  {
    const legacy = { render: jest.fn() };
    new InterpolatedTicker({ renderer: legacy, stage }).start({ update: jest.fn() });

    step(17);
    step(17);

    expect(legacy.render).toHaveBeenCalledTimes(2);
    expect(legacy.render).toHaveBeenNthCalledWith(1, stage);
    expect(legacy.render).toHaveBeenNthCalledWith(2, stage);
  });
});

describe("InterpolatedTicker with drawLatestWhenInStep", () =>
{
  const UPDATE_120 = 1000 / 120;

  beforeEach(() =>
  {
    now = 0;
    capture.mockClear();
    lerp.mockClear();
  });

  /** The progress of each render, at a steady display refresh rate. */
  function renderProgress(displayHz: number, frames: number, drawLatestWhenInStep?: boolean)
  {
    const ticker = new InterpolatedTicker({
      renderer: { render: jest.fn() },
      stage: new Container(),
      fixedDeltaMS: UPDATE_120,
      maxFrameTimeMS: 1000,
      drawLatestWhenInStep,
    });
    const progress: number[] = [];

    ticker.start({ update: jest.fn(), render: (_, p) => progress.push(p) });

    const start = now;
    for (let frame = 1; frame <= frames; frame++)
    {
      now = start + frame * 1000 / displayHz;
      rafCb!(now);
    }

    ticker.stop();

    return { progress, ticker };
  }

  test.each([30, 60, 120])("draws the latest update on a %iHz display", (hz) =>
  {
    const { progress, ticker } = renderProgress(hz, 200);

    expect(progress.slice(100).every((p) => p === 1)).toBe(true);
    expect(ticker.drawsLatest).toBe(true);
  });

  test("stops capturing and lerping once it draws the latest", () =>
  {
    renderProgress(60, 200);

    // ~61 renders to switch, out of 200
    expect(capture.mock.calls.length).toBeLessThan(70);
    expect(lerp.mock.calls.length).toBeLessThanOrEqual(capture.mock.calls.length);
  });

  test("stays on the latest update through 59.94Hz corrections", () =>
  {
    const { progress } = renderProgress(59.94, 3000);

    expect(progress.slice(100).every((p) => p === 1)).toBe(true);
  });

  test("blends until the display has kept in step for a while", () =>
  {
    const { progress } = renderProgress(60, 200);

    expect(progress.slice(0, 50).every((p) => p === 0)).toBe(true);
  });

  test.each([144, 240, 50])("keeps blending on a %iHz display", (hz) =>
  {
    const { progress, ticker } = renderProgress(hz, 500);

    expect(progress.slice(100).some((p) => p < 1)).toBe(true);
    expect(ticker.drawsLatest).toBe(false);
  });

  test("switches on a render where nothing moved", () =>
  {
    let still = false;
    lerp.mockImplementation(() => !still);

    const moving = renderProgress(60, 200);
    expect(moving.ticker.drawsLatest).toBe(false);

    still = true;
    const { ticker, progress } = renderProgress(60, 200);
    expect(ticker.drawsLatest).toBe(true);
    expect(progress.indexOf(1)).toBeLessThan(70);

    lerp.mockReset();
  });

  test("switches anyway when things never stop moving", () =>
  {
    lerp.mockImplementation(() => true);

    const { ticker, progress } = renderProgress(60, 500);

    expect(ticker.drawsLatest).toBe(true);
    expect(progress.indexOf(1)).toBeGreaterThan(300);

    lerp.mockReset();
  });

  test("can be turned off", () =>
  {
    const { progress, ticker } = renderProgress(60, 200, false);

    expect(progress.every((p) => p < 1)).toBe(true);
    expect(ticker.drawsLatest).toBe(false);
  });

  /**
   * Simulation time each render shows, at the given display rates in turn.
   */
  function shownTimes(phases: Array<[hz: number, frames: number]>)
  {
    let updates = 0;
    const shown: number[] = [];
    const ticker = new InterpolatedTicker({
      renderer: { render: jest.fn() },
      stage: new Container(),
      fixedDeltaMS: UPDATE_120,
      maxFrameTimeMS: 1000,
    });

    ticker.start({
      update: () => updates++,
      render: (_, p) => shown.push((updates - 1 + p) * UPDATE_120),
    });

    for (const [hz, frames] of phases)
    {
      for (let frame = 0; frame < frames; frame++)
      {
        now += 1000 / hz;
        rafCb!(now);
      }
    }

    ticker.stop();

    return shown;
  }

  test("never goes back in time when it switches", () =>
  {
    const shown = shownTimes([[60, 200], [144, 300], [60, 300]]);

    for (let i = 1; i < shown.length; i++) expect(shown[i]).toBeGreaterThanOrEqual(shown[i - 1]!);
  });
});

describe("InterpolatedTicker renderFPS", () =>
{
  beforeEach(() =>
  {
    now = 0;
  });

  /** Renders a second, over ten seconds at a steady display refresh rate. */
  function renderRate(renderFPS: number, displayHz: number, jitterMS = 0)
  {
    const renderer = { render: jest.fn() };
    const ticker = new InterpolatedTicker({ renderer, stage: new Container(), renderFPS });

    ticker.start({ update: jest.fn() });

    for (let frame = 1; frame <= displayHz * 10; frame++)
    {
      now = frame * 1000 / displayHz + (frame % 2 ? jitterMS : -jitterMS);
      rafCb!(now);
    }

    ticker.stop();

    return renderer.render.mock.calls.length / 10;
  }

  test.each([
    [30, 60], [30, 120], [30, 144], [30, 165], [30, 240],
    [60, 144], [60, 240], [72, 144],
  ])("averages %ifps on a %iHz display", (fps, hz) =>
  {
    expect(renderRate(fps, hz)).toBeCloseTo(fps, 0);
  });

  test("holds through timestamp jitter", () =>
  {
    expect(renderRate(30, 144, 1)).toBeCloseTo(30, 0);
  });

  test("renders every frame on a display slower than renderFPS", () =>
  {
    expect(renderRate(120, 60)).toBeCloseTo(60, 0);
  });
});
