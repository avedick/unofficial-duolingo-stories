import assert from "node:assert/strict";
import test from "node:test";
import {
  getDeviceUserAgent,
  getOrCreateDeviceId,
  OFFLINE_STORAGE_VERSION,
} from "./deviceId";

test("OFFLINE_STORAGE_VERSION is a positive integer", () => {
  assert.equal(Number.isInteger(OFFLINE_STORAGE_VERSION), true);
  assert.ok(OFFLINE_STORAGE_VERSION >= 1);
});

test("getOrCreateDeviceId returns a non-empty string when window is undefined", () => {
  const id = getOrCreateDeviceId();
  assert.equal(typeof id, "string");
  assert.ok(id.length > 0);
});

test("getOrCreateDeviceId persists ID in localStorage", () => {
  const store = new Map<string, string>();
  const prevWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
      },
    },
  });

  try {
    const first = getOrCreateDeviceId();
    const second = getOrCreateDeviceId();
    assert.equal(first, second);
    assert.ok(store.size === 1);
  } finally {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: prevWindow,
    });
  }
});

test("getDeviceUserAgent returns a non-empty string", () => {
  assert.ok(getDeviceUserAgent().length > 0);
});
