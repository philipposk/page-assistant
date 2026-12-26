// Exercise the rendered sidebar with the real in-memory history store, without a network or account.
import test from "node:test";
import assert from "node:assert/strict";
import { ChatHistoryStore } from "../dist/chatHistory.js";
import { ChatSidebar } from "../dist/chatSidebar.js";

class Element {
  children = [];
  className = "";
  classList = { add: (value) => { this.className += " " + value; } };
  set innerHTML(_) { this.children = []; }
  appendChild(child) { this.children.push(child); return child; }
  append(...children) { this.children.push(...children); }
  setAttribute() {}
}

function fixture(t) {
  const oldDoc = globalThis.document, oldWin = globalThis.window;
  globalThis.document = { createElement: () => new Element() };
  globalThis.window = new EventTarget();
  let sidebar;
  t.after(() => {
    sidebar?.destroy();
    if (oldDoc === undefined) delete globalThis.document; else globalThis.document = oldDoc;
    if (oldWin === undefined) delete globalThis.window; else globalThis.window = oldWin;
  });
  const store = new ChatHistoryStore("synthetic", { persist: false });
  const rows = (prefix, count, opts) => Array.from({length:count}, (_, i) => ({
    id: prefix + i, title: prefix + i, messages: [], createdAt: "2030-01-01", updatedAt: "2030-01-01", ...opts,
  }));
  store.useMemory({ groups: [{id:"g", name:"Folder"}], sessions: [
    ...rows("Filed ", 17, {groupId:"g"}), ...rows("Archived ", 22, {archived:true}),
    ...rows("Recent ", 16, {}), ...rows("Pinned ", 1, {pinned:true}),
  ] });
  let selected;
  sidebar = new ChatSidebar(store, {onSelect: id => { selected = id; }, onSearch() {}}, null);
  const shell = sidebar.render();
  const list = shell.children.find(x => x.className === "sidebar-list");
  const input = shell.children.find(x => x.className === "sidebar-head").children[0];
  const sections = () => {
    const result = {};
    let section;
    for (const child of list.children) {
      if (child.className === "section-label") section = result[child.textContent] = {rows:[]};
      else if (child.className === "show-more") section.more = child;
      else section.rows.push(child);
    }
    return result;
  };
  return { sections, input, selected: () => selected };
}

test("archived conversations are visible without knowing their titles, and can be reopened beyond page one", t => {
  const {sections, selected} = fixture(t);
  const first = sections().Archived;
  assert.ok(first, "sidebar offers the archive without a search");
  assert.equal(first.rows.length, 5);
  first.more.onclick();
  assert.equal(sections().Archived.rows.length, 20);
  sections().Archived.more.onclick();
  const last = sections().Archived.rows.at(-1);
  last.onclick();
  assert.equal(selected(), "Archived 21");
  assert.equal(sections().Archived.more, undefined);
});

test("expanding one folder leaves recent chats and archived pages untouched, and search starts fresh", t => {
  const {sections, input} = fixture(t);
  const first = sections();
  assert.equal(first.Folder.rows.length, 15);
  assert.ok(first.Folder.more, "older items are reachable inside the folder");
  first.Folder.more.onclick();
  assert.equal(sections().Folder.rows.length, 17);
  assert.equal(sections().Recent.rows.length, 15);
  assert.equal(sections().Archived.rows.length, 5);
  assert.equal(sections().Pinned.rows.length, 1);
  input.value = "Filed";
  input.oninput();
  assert.equal(sections().Folder.rows.length, 15);
  assert.equal(sections().Recent, undefined);
});
