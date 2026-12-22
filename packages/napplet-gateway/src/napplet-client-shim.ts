/**
 * Shell-owned napplet client shim injected around the NIP-5D namespace prelude.
 *
 * Dependency binding gaps corrected in the iframe wrapper:
 * - CF-02/CF-03: id-less `config.schemaError` settles pending `config.get` calls as a
 *   coded rejection, schema errors carry `code` + `message`, `onSchemaError` returns a
 *   Subscription, and `config.get`/`registerSchema` rejections retain the error code.
 * - CF-04: local `config.subscribe` listeners ref-count one wire subscription.
 * - CF-06: `config.openSettings` forwards only the spec's `section` option.
 * - L-03: `link.open` resolves the projected LinkOpenResult instead of the wire envelope.
 * - OB-05: outbox methods project contract result objects and reject error envelopes.
 * - RL-02: `relay.subscribe(filters, options?)` returns a Subscription handle with
 *   `on("event" | "eose" | "closed", handler)` and `close()`, while preserving the
 *   prelude's legacy positional callback call form.
 * - C-03: oversized `inc.emit` topics are rejected before emission by the binding.
 * - R-04: `bytesAsObjectURL` swallows late rejections, cancels stale results on revoke, and
 *   participates in `revokeAllObjectURLs`.
 */
import { NAP_INC_TOPIC_MAX_BYTES } from "./napplet-inc-limits.js";

const PRE_SCRIPT = `
<script data-shell-napplet-shim-pre>
(function () {
  var OriginalMessageChannel = window.MessageChannel;
  var captured = null;
  function CaptureMessageChannel() {
    var channel = new OriginalMessageChannel();
    if (!captured) {
      captured = channel;
      try { window.__shellNappletPort = channel.port1; } catch (error) {}
    }
    return channel;
  }
  CaptureMessageChannel.prototype = OriginalMessageChannel.prototype;
  try { window.MessageChannel = CaptureMessageChannel; } catch (error) {}
  try {
    window.__shellRestoreMessageChannel = function () {
      if (window.MessageChannel === CaptureMessageChannel) window.MessageChannel = OriginalMessageChannel;
      try { delete window.__shellRestoreMessageChannel; } catch (error) {}
    };
  } catch (error) {}
})();
</script>`;

const POST_SCRIPT = `
<script data-shell-napplet-shim>
(function () {
  var restore = window.__shellRestoreMessageChannel;
  if (typeof restore === "function") restore();
  var port = window.__shellNappletPort;
  try { delete window.__shellNappletPort; } catch (error) {}
  var ns = window.napplet;
  if (!ns || typeof ns !== "object") return;

  var safeCall = function (handler, value) {
    try { handler(value); } catch (error) { setTimeout(function () { throw error; }, 0); }
  };
  var makeId = function () {
    if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
    return "napplet-" + Date.now() + "-" + Math.random().toString(16).slice(2);
  };
  var own = function (value, key) { return Object.prototype.hasOwnProperty.call(value, key); };

  var config = ns.config;
  if (config && typeof config === "object") {
    var lastSchemaError = null;
    var pendingGets = [];
    var toSchemaError = function (msg) {
      return {
        code: typeof msg.code === "string" && msg.code.length > 0 ? msg.code : "invalid-schema",
        message: typeof msg.error === "string" && msg.error.length > 0
          ? msg.error
          : typeof msg.message === "string" && msg.message.length > 0
            ? msg.message
            : "configuration schema error"
      };
    };
    var schemaFailure = function (schemaError) {
      var failure = new Error(schemaError && schemaError.message ? schemaError.message : "configuration unavailable");
      if (schemaError && typeof schemaError.code === "string" && schemaError.code) failure.code = schemaError.code;
      return failure;
    };
    var rejectPendingGets = function (schemaError) {
      var pending = pendingGets.splice(0);
      for (var index = 0; index < pending.length; index += 1) {
        if (pending[index].settled) continue;
        pending[index].reject(schemaFailure(schemaError));
      }
    };
    if (port && typeof port.addEventListener === "function") {
      port.addEventListener("message", function (event) {
        if (event.currentTarget !== port) return;
        var msg = event.data;
        if (!msg || typeof msg !== "object" || msg.type !== "config.schemaError") return;
        lastSchemaError = toSchemaError(msg);
        rejectPendingGets(lastSchemaError);
      });
    }
    var originalOnSchemaError = config.onSchemaError;
    if (typeof originalOnSchemaError === "function") {
      try {
        originalOnSchemaError.call(config, function (msg) {
          if (msg && typeof msg === "object") {
            lastSchemaError = toSchemaError(msg);
            rejectPendingGets(lastSchemaError);
          }
        });
      } catch (error) {}
      config.onSchemaError = function (callback) {
        if (typeof callback !== "function") throw new TypeError("config.onSchemaError callback must be a function");
        var off = originalOnSchemaError.call(config, function (msg) {
          if (!msg || typeof msg !== "object" || msg.type !== "config.schemaError") return;
          var error = toSchemaError(msg);
          lastSchemaError = error;
          safeCall(callback, { code: error.code, message: error.message });
        });
        return {
          close: function () {
            if (typeof off === "function") off();
            else if (off && typeof off.close === "function") off.close();
          }
        };
      };
    }
    var originalRegisterSchema = config.registerSchema;
    if (typeof originalRegisterSchema === "function") {
      config.registerSchema = function (schema, version) {
        return originalRegisterSchema.call(config, schema, version).catch(function (error) {
          return new Promise(function (_resolve, reject) {
            setTimeout(function () {
              var failure = new Error(error && error.message ? error.message : "schema registration failed");
              if (lastSchemaError && lastSchemaError.code) failure.code = lastSchemaError.code;
              reject(failure);
            }, 0);
          });
        });
      };
    }
    var originalGet = config.get;
    if (typeof originalGet === "function") {
      config.get = function () {
        return new Promise(function (resolve, reject) {
          var entry = { settled: false, reject: function () {} };
          var settle = function () {
            var index = pendingGets.indexOf(entry);
            if (index >= 0) pendingGets.splice(index, 1);
          };
          entry.reject = function (failure) {
            if (entry.settled) return;
            entry.settled = true;
            settle();
            reject(failure);
          };
          pendingGets.push(entry);
          var pending;
          try { pending = originalGet.call(config); } catch (error) { pending = Promise.reject(error); }
          Promise.resolve(pending).then(function (values) {
            if (entry.settled) return;
            entry.settled = true;
            settle();
            resolve(values);
          }, function (error) {
            if (entry.settled) return;
            entry.settled = true;
            settle();
            var failure = new Error(error && error.message ? error.message : "configuration unavailable");
            if (lastSchemaError && lastSchemaError.code) failure.code = lastSchemaError.code;
            reject(failure);
          });
        });
      };
    }
    var originalSubscribe = config.subscribe;
    if (typeof originalSubscribe === "function") {
      var localSubscribers = [];
      var wireSubscription = null;
      var lastValues;
      config.subscribe = function (callback) {
        if (typeof callback !== "function") throw new TypeError("config.subscribe callback must be a function");
        localSubscribers.push(callback);
        if (!wireSubscription) {
          wireSubscription = originalSubscribe.call(config, function (values) {
            lastValues = values;
            var snapshot = localSubscribers.slice();
            for (var index = 0; index < snapshot.length; index += 1) safeCall(snapshot[index], values);
          });
        } else if (lastValues !== undefined) {
          safeCall(callback, lastValues);
        }
        var closed = false;
        return {
          close: function () {
            if (closed) return;
            closed = true;
            var index = localSubscribers.indexOf(callback);
            if (index >= 0) localSubscribers.splice(index, 1);
            if (localSubscribers.length === 0) {
              var subscription = wireSubscription;
              wireSubscription = null;
              lastValues = undefined;
              if (subscription && typeof subscription.close === "function") subscription.close();
            }
          }
        };
      };
    }
    var originalOpenSettings = config.openSettings;
    if (typeof originalOpenSettings === "function") {
      config.openSettings = function (options) {
        var section;
        if (options && typeof options === "object" && typeof options.section === "string" && options.section.length > 0) {
          section = options.section;
        }
        return originalOpenSettings.call(config, section === undefined ? {} : { section: section });
      };
    }
  }

  var link = ns.link;
  if (link && typeof link.open === "function") {
    var originalLinkOpen = link.open;
    link.open = function (url, options) {
      return originalLinkOpen.call(link, url, options).then(function (raw) {
        if (!raw || typeof raw !== "object") throw new Error("link.open returned malformed result");
        if (raw.type && typeof raw.type === "string" && raw.type.slice(-6) === ".error") {
          throw new Error(typeof raw.error === "string" && raw.error ? raw.error : "link.open failed");
        }
        if (raw.status !== "opened" && raw.status !== "denied") {
          throw new Error(typeof raw.error === "string" && raw.error ? raw.error : "link.open result missing status");
        }
        var result = { status: raw.status };
        if (typeof raw.error === "string" && raw.error.length > 0) result.error = raw.error;
        return result;
      });
    };
  }

  var outbox = ns.outbox;
  if (outbox && typeof outbox === "object") {
    var project = function (raw, type) {
      if (!raw || typeof raw !== "object") throw new Error(type + " returned malformed result");
      if (raw.type && typeof raw.type === "string" && raw.type.slice(-6) === ".error") {
        throw new Error(typeof raw.error === "string" && raw.error ? raw.error : type + " failed");
      }
      var result = {};
      for (var key in raw) {
        if (!own(raw, key) || key === "type" || key === "id") continue;
        result[key] = raw[key];
      }
      return result;
    };
    var wrapOutbox = function (name, type) {
      var original = outbox[name];
      if (typeof original !== "function") return;
      outbox[name] = function () {
        return original.apply(outbox, Array.prototype.slice.call(arguments)).then(function (raw) {
          return project(raw, type);
        });
      };
    };
    wrapOutbox("getEvent", "outbox.getEvent");
    wrapOutbox("query", "outbox.query");
    wrapOutbox("publish", "outbox.publish");
    var originalResolveRelays = outbox.resolveRelays;
    if (typeof originalResolveRelays === "function") {
      outbox.resolveRelays = function (target) {
        return originalResolveRelays.call(outbox, target).then(function (raw) {
          if (!raw || typeof raw !== "object") throw new Error("outbox.resolveRelays returned malformed plan");
          if (raw.type && typeof raw.type === "string" && raw.type.slice(-6) === ".error") {
            throw new Error(typeof raw.error === "string" && raw.error ? raw.error : "relay plan unavailable");
          }
          if (!Array.isArray(raw.relays) || typeof raw.source !== "string") {
            throw new Error(typeof raw.error === "string" && raw.error ? raw.error : "relay plan unavailable");
          }
          var plan = { relays: raw.relays.slice(), source: raw.source };
          if (Array.isArray(raw.missingAuthors)) plan.missingAuthors = raw.missingAuthors.slice();
          return plan;
        });
      };
    }
  }

  var relay = ns.relay;
  if (relay && typeof relay === "object" && port && typeof port.addEventListener === "function") {
    relay.subscribe = function (filters, second, third, fourth) {
      var legacy = typeof second === "function";
      var options = legacy ? fourth : second;
      if (options !== undefined && options !== null && (typeof options !== "object" || Array.isArray(options))) {
        throw new TypeError("relay.subscribe options must be an object");
      }
      var subId = makeId();
      var handlers = { event: [], eose: [], closed: [] };
      if (legacy) {
        handlers.event.push(second);
        if (typeof third === "function") handlers.eose.push(third);
      }
      var closed = false;
      var cleanup = function () {
        if (closed) return;
        closed = true;
        try { port.removeEventListener("message", listener); } catch (error) {}
      };
      var listener = function (event) {
        if (event.currentTarget !== port) return;
        var msg = event.data;
        if (!msg || typeof msg !== "object" || msg.subId !== subId) return;
        if (msg.type === "relay.event") {
          if (!msg.result || typeof msg.result !== "object") return;
          var eventHandlers = handlers.event.slice();
          for (var index = 0; index < eventHandlers.length; index += 1) safeCall(eventHandlers[index], msg.result);
        } else if (msg.type === "relay.eose") {
          var eoseHandlers = handlers.eose.slice();
          for (var eoseIndex = 0; eoseIndex < eoseHandlers.length; eoseIndex += 1) safeCall(eoseHandlers[eoseIndex], undefined);
        } else if (msg.type === "relay.closed") {
          var reason = typeof msg.reason === "string" ? msg.reason : undefined;
          var closedHandlers = handlers.closed.slice();
          cleanup();
          for (var closedIndex = 0; closedIndex < closedHandlers.length; closedIndex += 1) safeCall(closedHandlers[closedIndex], reason);
        }
      };
      var wire = {
        type: "relay.subscribe",
        id: makeId(),
        subId: subId,
        filters: Array.isArray(filters) ? filters : [filters]
      };
      if (options && typeof options.relay === "string" && options.relay.length > 0) wire.relay = options.relay;
      port.addEventListener("message", listener);
      try { port.postMessage(wire); } catch (error) { cleanup(); throw error; }
      return {
        close: function () {
          if (closed) return;
          try { port.postMessage({ type: "relay.close", id: makeId(), subId: subId }); } catch (error) {}
          cleanup();
        },
        on: function (name, callback) {
          if (typeof callback !== "function") throw new TypeError("relay subscription handler must be a function");
          if (name !== "event" && name !== "eose" && name !== "closed") {
            throw new TypeError("relay subscription event must be event, eose, or closed");
          }
          if (closed) return { close: function () {} };
          var list = handlers[name];
          list.push(callback);
          var removed = false;
          return {
            close: function () {
              if (removed) return;
              removed = true;
              var index = list.indexOf(callback);
              if (index >= 0) list.splice(index, 1);
            }
          };
        }
      };
    };
  }

  var resource = ns.resource;
  if (resource && typeof resource === "object" && typeof resource.bytes === "function" && typeof resource.bytesAsObjectURL === "function") {
    var trackedObjectUrls = [];
    var removeTrackedObjectUrl = function (url) {
      var index = trackedObjectUrls.indexOf(url);
      if (index >= 0) trackedObjectUrls.splice(index, 1);
    };
    var originalRevokeAllObjectUrls = typeof resource.revokeAllObjectURLs === "function" ? resource.revokeAllObjectURLs : null;
    var bytesForObjectUrl = resource.bytes;
    resource.bytesAsObjectURL = function (url) {
      var objectUrl = "";
      var revoked = false;
      var revokeObjectUrl = function () {
        if (!objectUrl) return;
        try { window.URL.revokeObjectURL(objectUrl); } catch (error) {}
        removeTrackedObjectUrl(objectUrl);
        objectUrl = "";
      };
      var pending;
      try { pending = bytesForObjectUrl.call(resource, url); } catch (error) { pending = Promise.reject(error); }
      var handle = {
        get url() { return objectUrl; },
        revoke: function () {
          if (revoked) return;
          revoked = true;
          revokeObjectUrl();
        }
      };
      Promise.resolve(pending).then(function (blob) {
        if (revoked) return;
        try {
          objectUrl = window.URL.createObjectURL(blob);
          trackedObjectUrls.push(objectUrl);
        } catch (error) { objectUrl = ""; }
      }).catch(function () {});
      return handle;
    };
    resource.revokeAllObjectURLs = function () {
      while (trackedObjectUrls.length > 0) {
        var value = trackedObjectUrls.pop();
        try { window.URL.revokeObjectURL(value); } catch (error) {}
      }
      if (originalRevokeAllObjectUrls) originalRevokeAllObjectUrls.call(resource);
    };
  }

  var inc = ns.inc;
  if (inc && typeof inc === "object" && typeof inc.emit === "function") {
    var maxIncTopicBytes = ${NAP_INC_TOPIC_MAX_BYTES};
    var incTopicByteLength = function (topic) {
      if (typeof TextEncoder === "function") return new TextEncoder().encode(topic).length;
      var bytes = 0;
      for (var index = 0; index < topic.length; index += 1) {
        var code = topic.charCodeAt(index);
        if (code < 0x80) bytes += 1;
        else if (code < 0x800) bytes += 2;
        else if (code >= 0xd800 && code <= 0xdbff) { bytes += 4; index += 1; }
        else bytes += 3;
      }
      return bytes;
    };
    var routedIncTopic = function (topic) {
      if (typeof topic !== "string") return topic;
      var pathEnd = topic.search(/[?#]/);
      var path = pathEnd === -1 ? topic : topic.slice(0, pathEnd);
      if (/^napplet:[^/?#]+\\/[^/?#]+$/.test(path)) return path;
      return topic;
    };
    var originalEmit = inc.emit;
    inc.emit = function (topic) {
      var candidate = routedIncTopic(topic);
      if (typeof candidate === "string" && incTopicByteLength(candidate) > maxIncTopicBytes) {
        throw new RangeError("INC topic exceeds " + maxIncTopicBytes + " bytes");
      }
      return originalEmit.apply(inc, arguments);
    };
  }
})();
</script>`;

export function injectNappletClientShim(srcdoc: string): string {
  const marker = "<script data-kehto-nip5d-injection>";
  const start = srcdoc.indexOf(marker);
  if (start < 0) return srcdoc;
  const close = "</script>";
  const end = srcdoc.indexOf(close, start + marker.length);
  if (end < 0) return srcdoc;
  const after = end + close.length;
  // NIP-5D requires the CSP meta element to stay the first element in <head>.
  // Inject the capture prelude immediately before the NIP-5D namespace script,
  // i.e. after the Kehto head bootstrap (which starts with the CSP meta).
  return srcdoc.slice(0, start) + PRE_SCRIPT + srcdoc.slice(start, after) + POST_SCRIPT + srcdoc.slice(after);
}
