import type { Build } from '../../src/core/engine/types.ts';
import { api } from './api.ts';

/** What a build on screen is kept as: a saved build, or a game save that has not been changed yet. */
export interface SaveTarget {
  id: string;
  name: string;
  /** The character a saved build was made from. */
  from?: string;
}

export interface SaverEvents {
  /** The first change to a game save made a saved build of it; later changes go there. */
  onFork: (target: SaveTarget, was: string) => void;
  onSaved: (target: SaveTarget) => void;
  onError: (e: Error) => void;
}

/** A name with a suffix, cut so both fit in the 80 characters a build name may have. */
export const withSuffix = (name: string, suffix: string) => name.slice(0, 80 - suffix.length) + suffix;
const isSaved = (id: string) => id.startsWith('saved:');

/**
 * Keeps one build on the server as it changes: writes wait a moment for more changes, never
 * overlap, and the last change always wins. Game saves are never written: the first change to
 * one makes a saved build named after it.
 */
export class AutoSaver {
  target: SaveTarget;
  private events: SaverEvents;
  private latest?: Build;
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<boolean>;
  constructor(target: SaveTarget, events: SaverEvents) {
    this.target = target;
    this.events = events;
  }
  queue(build: Build, delay = 600): void {
    this.latest = build;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), delay);
  }
  /** Write anything waiting now. False when a write failed: that change is still waiting and the next flush tries it again. */
  flush(): Promise<boolean> {
    clearTimeout(this.timer);
    this.running ??= this.drain().finally(() => (this.running = undefined));
    return this.running;
  }
  /** Drop a change that has not been written yet. */
  cancel(): void {
    clearTimeout(this.timer);
    this.latest = undefined;
  }
  private async drain(): Promise<boolean> {
    while (this.latest) {
      const build = this.latest;
      this.latest = undefined;
      try {
        if (isSaved(this.target.id)) {
          await api.saveBuild(this.target.name, build, this.target.from, this.target.id);
        } else {
          const was = this.target.id;
          const r = await api.saveBuild(withSuffix(this.target.name, ' (edited)'), build, this.target.name, undefined, true);
          this.target = { id: r.id, name: r.name, from: this.target.name };
          this.events.onFork(this.target, was);
        }
        this.events.onSaved(this.target);
      } catch (e) {
        // keep the change (unless a newer one has come in) and stop: trying again at once would spin
        this.latest ??= build;
        this.events.onError(e as Error);
        return false;
      }
    }
    return true;
  }
}
