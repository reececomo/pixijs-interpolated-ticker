import type { Container } from "pixi.js";
import { fpsCounter } from "./fps";
import { ContainerInterpolator, ContainerInterpolatorOptions } from "./ContainerInterpolator";
import { snapFrameMS } from "./snapFrameMS";


interface IRendererLike {
  render: (stage: Container) => void;
}

interface RenderOptionsLike {
  container: Container;
  target: unknown;
  clearColor: unknown;
  clear: unknown;
  transform: unknown;
}

export interface LifecycleEventHooks
{
  /**
   * The fixed-timestep update/tick function.
   *
   * Any changes to containers made here will be
   * interpolated in the `render()` callback.
   */
  update: (fixedDeltaMS: number) => void;

  /**
   * A render frame is about to occur.
   *
   * Before container interpolation is applied.
   *
   * @example
   * event.prepareRender(…) // ⛳️ <-- You are here
   * // << containers interpolated
   * event.render(…)
   * // << PIXI renderer renders scene graph
   * event.postRender(…)
   */
  prepareRender?: (renderDeltaMS: number) => void;

  /**
   * A render frame is about to occur.
   *
   * After container interpolation is applied.
   *
   * @example
   * event.prepareRender(…)
   * // << containers interpolated
   * event.render(…) // ⛳️ <-- You are here
   * // << PIXI renderer renders scene graph
   * event.postRender(…)
   */
  render?: (renderDeltaMS: number, blend: number) => void;

  /**
   * A render has completed and been sent.
   *
   * After container interpolation is applied.
   *
   * @example
   * event.prepareRender(…)
   * // << containers interpolated
   * event.render(…)
   * // << PIXI renderer renders scene graph
   * event.postRender(…) // ⛳️ <-- You are here
   */
  postRender?: (renderDeltaMS: number) => void;
}

export interface InterpolatedTickerOptions
{
  /**
   * Render function provider.
   */
  renderer: IRendererLike;

  /**
   * Stage root view.
   */
  stage: Container;

  /**
   * Fixed timestep interval in milliseconds.
   *
   * @default 16.666666666666668
   */
  fixedDeltaMS?: number;

  /**
   * Whether frame smoothing is enabled.
   *
   * When enabled, container values (position, scale, rotation, alpha) are
   * rendered at interpolated positions.
   *
   * @default true
   */
  interpolation?: boolean;

  /**
   * Container interpolation options.
   */
  interpolationOptions?: ContainerInterpolatorOptions;

  /**
   * Draw the latest update instead of blending while every render advances
   * the same whole number of updates, e.g. a 30, 60 or 120Hz display at
   * 120 updates a second. Blending there only ever draws the previous update,
   * so this is as smooth and one update sooner.
   *
   * Frame times within 1ms of a whole number of updates are snapped to it.
   * It switches after about 60 renders in step, and back on a render with no
   * update or two out of step in a row, so it never flips frame to frame.
   * It switches on a render where nothing moved, so the switch can't be seen,
   * unless that takes over 300 renders.
   *
   * @default true
   */
  drawLatestWhenInStep?: boolean;

  /**
   * The display refresh rate to target (in frames per second). Actual render
   * rate will vary on different displays.
   *
   * A value of `0` means unlimited refresh rate.
   *
   * @default 0
   */
  renderFPS?: number;

  /**
   * When `renderFPS` set, how much earlier than its slot a render may come,
   * in milliseconds. Never more than half a display frame, so renders
   * average `renderFPS` on any display faster than it.
   *
   * @default 7
   */
  renderIntervalToleranceMS?: number;

  /**
   * Maximum frame time in milliseconds that fixed updates may accrue for
   * before frame time stops accruing. Scaled by `speed`.
   *
   * @default fixedDeltaMs*3
   */
  maxFrameTimeMS?: number;

  /**
   * The minimum interval in milliseconds that fluctuations in FPS are reported.
   *
   * Listen for "fps" and "devicefps" events.
   *
   * @default 1000
   */
  fpsIntervalMS?: number;

  /**
   * The precision for FPS reporting.
   *
   * @default 1.0
   */
  fpsPrecision?: number;
}

const EMPTY = (): void => {};

/** Float error must not cost an update when a frame is exactly one long. */
const UPDATE_EPSILON_MS = 1e-6;

/** How far the leftover time may move between two renders that are in step. */
const IN_STEP_TOLERANCE_MS = 0.01;

/** About a second at 60Hz, so a lucky run of frames does not switch it. */
const IN_STEP_RENDERS_TO_DRAW_LATEST = 60;

/**
 * Renders to wait, once in step, for one where nothing moved. Switching there
 * can't be seen; switching while things move makes them jump an update ahead.
 */
const MAX_RENDERS_TO_WAIT_FOR_STILL = 300;

/** One out-of-step render is a snapping correction; two in a row is the display. */
const OUT_OF_STEP_RENDERS_TO_BLEND = 2;

type InterpolatedTickerEvent = {
  ["devicefps"] : [devicefps: number];
  ["fps"]       : [fps: number];
};

type Listener<E extends keyof InterpolatedTickerEvent> = (...params: [...InterpolatedTickerEvent[E]]) => void;

/**
 * A fixed-timestep ticker that separates updates from rendering.
 *
 * You update the scene graph in a fixed-timestep update loop, and it will
 * interpolate the transform of Containers during rendering.
 *
 * @see https://gafferongames.com/post/fix_your_timestep/
 */
export class InterpolatedTicker
{
  public readonly fixedDeltaMS: number;

  /**
   * Whether container interpolation is enabled.
   */
  public interpolation: boolean;

  /**
   * The rate that fixed updates are executed at, but does not
   * affect the `fixedDeltaMs` value, which is always constant.
   */
  public speed = 1;

  // ----- Private properties: -----

  private stage: Container;
  private renderer: IRendererLike;

  // ----- Internal properties: -----

  /** @internal */ private _$listeners: { [E in keyof InterpolatedTickerEvent]?: Listener<E>[] } = {};
  /** @internal */ private _$interpolationOptions?: ContainerInterpolatorOptions;
  /** @internal */ private _$drawLatestWhenInStep: boolean;
  /** @internal */ private _$drawsLatest = false;

  // ----- Fixed timestep loop properties: -----

  /** @internal */ private _$maxFrameTimeMS: number;
  /** @internal */ private _$rafRequestId?: number;

  // ----- Render loop properties: -----

  // render:
  /** @internal */ private _$renderIntervalToleranceMS: number;
  /** @internal */ private _$fpsIntervalMS: number;
  /** @internal */ private _$fpsPrecision: number;
  /** @internal */ private _$renderFPS = 0;
  /** @internal */ private _$renderIntervalMS = 0;

  // ----- Constructor: -----

  public constructor(options: InterpolatedTickerOptions)
  {
    this.fixedDeltaMS = options.fixedDeltaMS ?? 1000/60;
    this.interpolation = options.interpolation ?? true;

    this.renderer = options.renderer;
    this.stage = options.stage;
    this._$interpolationOptions = options.interpolationOptions;
    this._$drawLatestWhenInStep = options.drawLatestWhenInStep ?? true;

    this._$maxFrameTimeMS = options.maxFrameTimeMS ?? this.fixedDeltaMS * 3;
    this._$renderIntervalToleranceMS = options.renderIntervalToleranceMS ?? 7;
    this._$fpsIntervalMS = options.fpsIntervalMS ?? 1000;
    this._$fpsPrecision = options.fpsPrecision ?? 1;

    // apply setter
    this.renderFPS = options.renderFPS ?? 0;
  }

  // ----- Accessors: -----

  /**
   * Whether the ticker has started.
   */
  public get started(): boolean
  {
    return this._$rafRequestId != null;
  }

  /**
   * Whether renders draw the latest update rather than blending, as set by
   * `drawLatestWhenInStep`.
   */
  public get drawsLatest(): boolean
  {
    return this._$drawsLatest;
  }

  /**
   * The target refresh rate (in frames per second). Actual render refresh
   * rate may vary.
   *
   * A value of `0` means unlimited refresh rate.
   *
   * @default 0
   */
  public get renderFPS(): number { return this._$renderFPS; }
  public set renderFPS(value: number)
  {
    value = Math.max(value, 0);
    this._$renderFPS = value;

    this._$renderIntervalMS = value ? 1000/value : 0;
  }

  // ----- Methods: -----

  /**
   * Start the requestAnimationFrame loop.
   */
  public start(hooks: LifecycleEventHooks): this
  {
    if (this.started) this.stop();

    const updateFn        = hooks.update; // REQUIRED
    const prepareRenderFn = hooks.prepareRender ?? EMPTY;
    const renderFn        = hooks.render ?? EMPTY;
    const postRenderFn    = hooks.postRender ?? EMPTY;

    const trackDeviceFPS = fpsCounter({
      onChange: (devicefps) => this._$emit("devicefps", devicefps),
      intervalMS: this._$fpsIntervalMS,
      precision: this._$fpsPrecision,
    });

    const trackFPS = fpsCounter({
      onChange: (fps) => this._$emit("fps", fps),
      intervalMS: this._$fpsIntervalMS,
      precision: this._$fpsPrecision,
    });

    const interpolator = new ContainerInterpolator(this._$interpolationOptions);
    const renderer = this.renderer;
    const stage = this.stage;
    const renderOptions: RenderOptionsLike | undefined = "renderPipes" in renderer
      ? { container: stage, target: undefined, clearColor: undefined, clear: undefined, transform: undefined }
      : undefined;

    const fixedDeltaMS = this.fixedDeltaMS;
    const now = performance.now();

    const drawLatestWhenInStep = this._$drawLatestWhenInStep;
    const epsilonMS = drawLatestWhenInStep ? UPDATE_EPSILON_MS : 0;

    const clock = {
      then: now,
      renderthen: now,
      accumulatedMS: 0,
      /** Real time snapping has left out, paid back an update at a time. */
      snapDebtMS: 0,
      /** The leftover time at the last render. */
      renderAccumulatedMS: 0,
      /** When the next render is due, with `renderFPS` set. */
      nextRenderAt: now + this._$renderIntervalMS,
    };

    const step = { updatesSinceRender: 0, inStepRenders: 0, outOfStepRenders: 0, waitedRenders: 0, isReady: false };

    /** Whether the last update was captured, so renders can blend from it. */
    let blendFrame = false;

    this._$drawsLatest = false;

    /** Whether this render advanced by whole updates, the same as the last. */
    const trackStep = (): void =>
    {
      const updates = step.updatesSinceRender;
      const accumulatedMS = clock.accumulatedMS;

      const isInStep = updates > 0
        && Math.abs(accumulatedMS - clock.renderAccumulatedMS) <= IN_STEP_TOLERANCE_MS;

      step.updatesSinceRender = 0;
      clock.renderAccumulatedMS = accumulatedMS;

      if (isInStep)
      {
        step.outOfStepRenders = 0;

        if (step.inStepRenders < IN_STEP_RENDERS_TO_DRAW_LATEST) step.inStepRenders++;
        else step.isReady = true;

        return;
      }

      step.inStepRenders = 0;
      step.outOfStepRenders++;
      step.isReady = false;
      step.waitedRenders = 0;

      if (updates === 0 || step.outOfStepRenders >= OUT_OF_STEP_RENDERS_TO_BLEND)
      {
        this._$drawsLatest = false;
      }
    };

    const frameHandler = (now: DOMHighResTimeStamp): void =>
    {
      // schedule next update immediately
      this._$rafRequestId = requestAnimationFrame(frameHandler);

      // track frame time
      const elapsedMS = now - clock.then;
      clock.then = now;
      trackDeviceFPS(elapsedMS);

      let advanceMS = elapsedMS;

      if (drawLatestWhenInStep)
      {
        advanceMS = snapFrameMS(elapsedMS, fixedDeltaMS);
        clock.snapDebtMS += elapsedMS - advanceMS;

        if (Math.abs(clock.snapDebtMS) >= fixedDeltaMS)
        {
          advanceMS += clock.snapDebtMS;
          clock.snapDebtMS = 0;
        }
      }

      // accumulate scaled time
      clock.accumulatedMS += this.speed * Math.min(Math.max(0, advanceMS), this._$maxFrameTimeMS);

      // -------------------------------------
      // Fixed timestep update:
      // -------------------------------------
      //
      while (clock.accumulatedMS + epsilonMS >= fixedDeltaMS)
      {
        clock.accumulatedMS = Math.max(0, clock.accumulatedMS - fixedDeltaMS);

        // only the last update's starting state is blended from, and not at
        // all while drawing the latest
        if (clock.accumulatedMS + epsilonMS < fixedDeltaMS)
        {
          blendFrame = this.interpolation && !this._$drawsLatest;
          if (blendFrame) interpolator.capture(stage);
        }

        updateFn(fixedDeltaMS);
        step.updatesSinceRender++;
      }

      // -------------------------------------
      // Render frame:
      // -------------------------------------
      //
      let isRenderDue = true;
      const renderIntervalMS = this._$renderIntervalMS;

      if (renderIntervalMS > 0)
      {
        // renders keep to a fixed schedule, so they average renderFPS: timed
        // from the last render instead, each would round up to whole frames
        const toleranceMS = Math.min(this._$renderIntervalToleranceMS, elapsedMS / 2);

        isRenderDue = now >= clock.nextRenderAt - toleranceMS;

        if (isRenderDue)
        {
          // more than a render behind (a stall, or renderFPS just set): restart it
          if (now - clock.nextRenderAt > renderIntervalMS) clock.nextRenderAt = now;

          clock.nextRenderAt += renderIntervalMS;
        }
      }

      if (isRenderDue)
      {
        const rendernow = performance.now();
        const renderMS = rendernow - clock.renderthen;

        clock.renderthen = rendernow;

        if (drawLatestWhenInStep) trackStep();

        // the render that switches back has no capture yet, so it draws the
        // latest once more
        if (this._$drawsLatest) blendFrame = false;

        const progress = blendFrame ? clock.accumulatedMS/fixedDeltaMS : 1;

        // pre-render hooks
        prepareRenderFn(renderMS);
        const moved = blendFrame && interpolator.lerp(progress);

        if (step.isReady && !this._$drawsLatest)
        {
          // this render shows the latest already when nothing moved, so the
          // next can draw it without a jump
          if (!moved || ++step.waitedRenders >= MAX_RENDERS_TO_WAIT_FOR_STILL) this._$drawsLatest = true;
        }

        renderFn(renderMS, progress);

        // PIXI render
        if (renderOptions)
        {
          renderOptions.target = undefined;
          renderOptions.clearColor = undefined;
          renderOptions.clear = undefined;
          renderOptions.transform = undefined;
          renderer.render(renderOptions as unknown as Container);
        }
        else
        {
          renderer.render(stage);
        }

        // post-render hooks
        if (blendFrame) interpolator.unlerp();
        trackFPS(renderMS);
        postRenderFn(renderMS);
      }
    };

    // start
    this._$rafRequestId = requestAnimationFrame(frameHandler);

    return this;
  }

  /**
   * Stop requestAnimationFrame loop.
   */
  public stop(): void
  {
    if (this._$rafRequestId == null)
    {
      return;
    }

    cancelAnimationFrame(this._$rafRequestId);
    this._$rafRequestId = undefined;
  }

  // ----- Events: -----

  /**
   * Add an event listener.
   */
  public on<EventName extends keyof InterpolatedTickerEvent>(
    event: EventName,
    fn: Listener<EventName>
  ): this
  {
    (this._$listeners[event] ??= [] as any).push(fn);
    return this;
  }

  /**
   * Remove an event listener.
   */
  public off<EventName extends keyof InterpolatedTickerEvent>(
    event: EventName,
    fn: Listener<EventName>
  ): this
  {
    this._$listeners[event] = (this._$listeners[event] ??= []).filter(l => l !== fn);
    return this;
  }

  // ----- Private methods: -----

  /**
   * @internal
   */
  private _$emit<EventName extends keyof InterpolatedTickerEvent>(
    event: EventName,
    ...args: InterpolatedTickerEvent[EventName]
  ): void
  {
    for (const fn of (this._$listeners[event] ??= [])) fn(...args);
  }
}
