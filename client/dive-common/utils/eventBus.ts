/* eslint-disable @typescript-eslint/no-explicit-any -- handler argument lists are caller-defined */

/** Maps each event name to the argument list its handlers receive. */
export type EventMap = Record<string, any[]>;

export type EventHandler<Args extends any[] = any[]> = (...args: Args) => unknown;

interface Registration {
  handler: EventHandler;
  /** For `$once`: the handler the caller passed, so `$off` can match it. */
  original: EventHandler;
}

function reportError(event: PropertyKey, err: unknown) {
  console.error(`Error in event handler for "${String(event)}":`, err);
}

/**
 * Small emitter that replaces `new Vue()` used as an event bus (Vue 3 removes
 * `$on`/`$off`/`$once` from instances). It keeps the Vue 2 method names and
 * semantics so call sites don't change:
 *
 * - handlers run in registration order, over a snapshot of the list, so a
 *   handler that adds or removes handlers doesn't affect the current emit;
 * - a handler that throws (or returns a rejected promise) is logged and the
 *   remaining handlers still run, as Vue's `$emit` did;
 * - `$off()` removes everything, `$off(event)` removes all handlers for that
 *   event, and `$off(event, handler)` also removes a matching `$once`.
 *
 * Pass an `EventMap` to type event names and handler arguments.
 */
export default class EventBus<Events extends EventMap = EventMap> {
  private handlers = new Map<keyof Events, Registration[]>();

  $on<K extends keyof Events>(event: K, handler: EventHandler<Events[K]>): this {
    const list = this.handlers.get(event) ?? [];
    list.push({ handler: handler as EventHandler, original: handler as EventHandler });
    this.handlers.set(event, list);
    return this;
  }

  $once<K extends keyof Events>(event: K, handler: EventHandler<Events[K]>): this {
    const original = handler as EventHandler;
    const registration: Registration = {
      original,
      handler: (...args: any[]) => {
        this.removeRegistration(event, registration);
        return original(...args);
      },
    };
    const list = this.handlers.get(event) ?? [];
    list.push(registration);
    this.handlers.set(event, list);
    return this;
  }

  $off<K extends keyof Events>(event?: K, handler?: EventHandler<Events[K]>): this {
    if (event === undefined) {
      this.handlers.clear();
      return this;
    }
    if (handler === undefined) {
      this.handlers.delete(event);
      return this;
    }
    const list = this.handlers.get(event);
    if (!list) {
      return this;
    }
    // Remove the most recent matching registration, like Vue 2.
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i].original === handler) {
        list.splice(i, 1);
        break;
      }
    }
    if (!list.length) {
      this.handlers.delete(event);
    }
    return this;
  }

  $emit<K extends keyof Events>(event: K, ...args: Events[K]): this {
    const list = this.handlers.get(event);
    if (!list) {
      return this;
    }
    [...list].forEach(({ handler }) => {
      try {
        const result = handler(...args);
        if (result instanceof Promise) {
          result.catch((err) => reportError(event, err));
        }
      } catch (err) {
        reportError(event, err);
      }
    });
    return this;
  }

  private removeRegistration(event: keyof Events, registration: Registration) {
    const list = this.handlers.get(event);
    if (!list) {
      return;
    }
    const index = list.indexOf(registration);
    if (index !== -1) {
      list.splice(index, 1);
    }
    if (!list.length) {
      this.handlers.delete(event);
    }
  }
}

export function createEventBus<Events extends EventMap = EventMap>(): EventBus<Events> {
  return new EventBus<Events>();
}
