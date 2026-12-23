# Editors, and buttons that seem to do nothing

A rich text editor keeps a text of its own beside the one on the page. A text that only shows is gone when the form is sent. So look at what the page makes of it: a counter that counts, a button that is enabled, a "Saved" line.

| Editor, and what its element matches | How to put text in |
|---|---|
| Quill `.ql-editor`, ProseMirror and Tiptap `.ProseMirror`, Lexical `[data-lexical-editor]`, Draft.js `.public-DraftEditor-content`, Slate `[data-slate-editor]`, CKEditor 5 `.ck-editor__editable` | `safari_fill` for plain text in place of what is there, `safari_type_text` to add to it |
| Any of them, with bold, links, lists or headings | the paste below |
| TinyMCE `.tox-tinymce` | `safari_evaluate` with `tinymce.activeEditor.setContent(html)` |
| Code: Monaco, CodeMirror, Ace | `safari_replace_editor {text}` |
| One that takes none of these | `safari_native_type {selector, value}`: a real paste, for an unlocked screen |

A line break in the text presses no Enter, so in a chat nothing is sent until you send it.

## The paste

One `safari_evaluate`, with your selector and your text. It replaces what is there, and works on sites that refuse scripts too.

```js
const box = document.querySelector(".public-DraftEditor-content");
box.focus();
box.dispatchEvent(new FocusEvent("focus"));
box.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
getSelection().selectAllChildren(box);
await new Promise((done) => setTimeout(done, 100));
const data = new DataTransfer();
data.setData("text/plain", "First bold text");
data.setData("text/html", "<p>First <b>bold</b> text</p>");
const taken = !box.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
await new Promise((done) => setTimeout(done, 300));
return { taken, shows: box.innerText.slice(0, 200) };
```

`taken: false` means that nothing there listens for a paste, so it is a plain element, and `safari_fill` is right. How much of the formatting stays is up to the editor. This held in all seven editors of the table's first row, on their own demo pages, in December 2026.

## After it is filled in

- `safari_verify_state {selector, expected}` asks a field, ProseMirror (and Tiptap), Lexical and CodeMirror 6 for the whole text they hold, and a list for the words it shows. Of Quill, Draft.js, Slate and CKEditor it sees only the page, so there go by the counter or the button.
- A click that seems to do nothing often landed on a wrapper. Click by `ref` or by the visible text. For a plain form there is also `document.querySelector("form").requestSubmit()`.
- To know that a site accepted a post, call `safari_start_network_capture` before the click and `safari_network_details {filter:"/api/"}` after it. Publishing can take a minute and say nothing, so look for the post in its list before you click again.
- An editor in a frame of another site: `safari_list_frames`, then the paste as `safari_evaluate {script, frame}`.
