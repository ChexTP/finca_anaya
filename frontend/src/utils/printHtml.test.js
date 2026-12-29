import test from "node:test";
import assert from "node:assert/strict";
import { printHtmlDocument } from "./printHtml.js";

const html = '<html><head><title>Cotizacion</title></head><body>Cafe COP 100.000</body></html>';

const withBrowser = async (open, run) => {
  const previous = { window: globalThis.window, document: globalThis.document, timer: globalThis.setTimeout,
    create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  const state = { elements: [], revoked: [], timers: [], created: 0, printed: 0 };
  const createElement = (tag) => {
    const element = { tag, style: {}, children: [], events: {},
      appendChild(child) { this.children.push(child); },
      addEventListener(type, handler) { this.events[type] = handler; },
      remove() { this.removed = true; },
    };
    if (tag === "iframe") element.contentWindow = {
      document: { open() {}, write(value) { state.previewHtml = value; }, close() {} },
      focus() {}, print() { state.printed++; },
    };
    state.elements.push(element);
    return element;
  };
  globalThis.window = { open };
  globalThis.document = { createElement, getElementById: id => state.elements.find(el => el.id === id && !el.removed),
    body: { appendChild(el) { state.overlay = el; } } };
  globalThis.setTimeout = (handler, delay) => { state.timers.push({ handler, delay }); };
  URL.createObjectURL = () => { state.created++; return "blob:quotation"; };
  URL.revokeObjectURL = url => state.revoked.push(url);
  try { await run(state); } finally {
    if (previous.window === undefined) delete globalThis.window; else globalThis.window = previous.window;
    if (previous.document === undefined) delete globalThis.document; else globalThis.document = previous.document;
    globalThis.setTimeout = previous.timer;
    URL.createObjectURL = previous.create;
    URL.revokeObjectURL = previous.revoke;
  }
};

test("abre vista previa si window.open no existe o no es una funcion", async () => {
  for (const open of [undefined, null, false, "disabled"]) {
    await withBrowser(open, state => {
      printHtmlDocument(html, { title: "Cotizacion 001", createdBy: "Administrador" });
      assert.equal(state.created, 0);
      assert.equal(state.overlay.id, "print-preview-overlay");
      assert.ok(state.previewHtml.includes("Cafe COP 100.000"));
      assert.ok(state.previewHtml.includes("Creado por: Administrador"));
      assert.ok(state.previewHtml.includes('class="document-print-audit"'));
      const buttons = state.elements.filter(el => el.tag === "button");
      buttons[0].events.click();
      assert.equal(state.printed, 1);
      buttons[1].events.click();
      assert.equal(state.overlay.removed, true);
    });
  }
});

test("popups bloqueados o excepciones muestran la misma cotizacion y liberan el blob", async () => {
  for (const open of [() => null, () => { throw new TypeError("window.open is not a function"); }]) {
    await withBrowser(open, state => {
      printHtmlDocument(html);
      assert.ok(state.previewHtml.includes("Cafe COP 100.000"));
      assert.deepEqual(state.revoked, ["blob:quotation"]);
      assert.equal(state.timers.length, 0);
    });
  }
});

test("navegadores normales conservan la apertura de pestana y limpieza diferida", async () => {
  let args;
  await withBrowser((...values) => { args = values; return {}; }, state => {
    printHtmlDocument(html);
    assert.deepEqual(args, ["blob:quotation", "_blank", "noopener,noreferrer"]);
    assert.equal(state.overlay, undefined);
    assert.equal(state.timers[0].delay, 60000);
    state.timers[0].handler();
    assert.deepEqual(state.revoked, ["blob:quotation"]);
  });
});

test("reabrir la vista previa reemplaza la anterior sin duplicarla", async () => {
  await withBrowser(undefined, state => {
    printHtmlDocument(html);
    const first = state.overlay;
    printHtmlDocument(html);
    assert.equal(first.removed, true);
    assert.notEqual(state.overlay, first);
  });
});
