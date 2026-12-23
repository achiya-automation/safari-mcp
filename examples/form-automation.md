# Form Automation

Fill forms, select dropdowns, and submit -- works with plain HTML forms and modern frameworks (React, Vue, Angular, Svelte). Safari MCP uses native value setters and dispatches the correct events so framework state stays in sync.

## 1. Detect forms on a page

Before filling, discover what forms exist and get the right selectors.

```json
// Step 1: Navigate to a page with forms
{ "tool": "safari_new_tab", "arguments": { "url": "https://example.com/contact" } }

// Step 2: Auto-detect all forms, fields, and submit buttons
{ "tool": "safari_detect_forms", "arguments": {} }
```

**Expected output:** JSON listing each form with its fields, their types and selectors, and its submit buttons:
```json
[
  {
    "index": 0, "action": "https://example.com/contact", "method": "post", "id": "contact-form",
    "fieldCount": 4,
    "fields": [
      { "tag": "INPUT", "type": "text", "name": "name", "id": "name", "label": "Full Name", "placeholder": "", "required": true, "value": "", "selector": "#name" },
      { "tag": "INPUT", "type": "email", "name": "email", "id": "email", "label": "Email", "placeholder": "", "required": true, "value": "", "selector": "#email" },
      { "tag": "SELECT", "type": "select-one", "name": "subject", "id": "subject", "label": "Subject", "placeholder": "", "required": false, "value": "General", "selector": "#subject" },
      { "tag": "TEXTAREA", "type": "textarea", "name": "message", "id": "message", "label": "Message", "placeholder": "", "required": false, "value": "", "selector": "#message" }
    ],
    "hasSubmit": true,
    "submit": [{ "text": "Send", "selector": "button[type=\"submit\"]" }]
  }
]
```

Each selector leads to that field and to no other. Where none does, as in two web components of one kind, `selector` is `null` and a note says to take the field's `ref` from `safari_snapshot`. Fields that stand in no form come last, under `(no form tag)`.

## 2. Fill a single field

```json
{ "tool": "safari_fill", "arguments": { "selector": "#email", "value": "user@example.com" } }
```

**Expected output:** `Filled INPUT: 16 chars`. The field's value is set and input/change events are dispatched, so React/Vue state updates correctly.

## 3. Fill multiple fields at once

```json
{
  "tool": "safari_fill_form",
  "arguments": {
    "fields": [
      { "selector": "#name", "value": "Jane Smith" },
      { "selector": "#email", "value": "jane@example.com" },
      { "selector": "#message", "value": "I'd like to learn more about your services." }
    ]
  }
}
```

**Expected output:** One line for each field, such as `Filled: #name`. A field that did not keep its value is named with what it holds now.

A check box takes `true` or `false`, a radio button or a list the words you see beside it, a date something like `2026-12-25`.

## 4. Select a dropdown option

```json
// Native <select> dropdown
{ "tool": "safari_select_option", "arguments": { "selector": "#subject", "value": "Support" } }
```

**Expected output:** `Selected: "Support" (index 1)`. For custom dropdowns (React Select, Material UI), use click-based interaction instead:

```json
// Custom dropdown: click to open, then click the option
{ "tool": "safari_click", "arguments": { "selector": ".dropdown-trigger" } }
{ "tool": "safari_click", "arguments": { "text": "Support" } }
```

Where a react-select list does not answer clicks, `safari_react_select_set` chooses an option without opening the menu. In a list for several choices each call adds one, and the reply names all that are chosen.

## 5. Fill and submit in one call

Fill all fields and submit the form in a single operation.

```json
{
  "tool": "safari_fill_and_submit",
  "arguments": {
    "fields": [
      { "selector": "#name", "value": "Jane Smith" },
      { "selector": "#email", "value": "jane@example.com" },
      { "selector": "#subject", "value": "Sales" },
      { "selector": "#message", "value": "Interested in enterprise pricing." }
    ],
    "submitSelector": "button[type='submit']"
  }
}
```

**Expected output:** All fields filled, form submitted. When a field did not keep its value, nothing is submitted and the reply says what the field holds. If `submitSelector` is omitted, Safari MCP presses the submit button of the form that holds these fields, as Enter would. When it cannot tell which button that is, it submits nothing and says so.

## 6. Use snapshot refs for framework-heavy forms

On React/Angular apps, CSS selectors can be fragile. Use `safari_snapshot` to get stable ref IDs.

```json
// Step 1: Get the accessibility tree with ref IDs
{ "tool": "safari_snapshot", "arguments": {} }

// Output shows (shortened):
// <input ref="0_1" id="name" label="Full Name" type="text" required/>
// <input ref="0_2" id="email" label="Email" type="email" required/>
// <select ref="0_3" id="subject" label="Subject" value="General" options="General | Support | Sales">General</select>
// <textarea ref="0_4" id="message" label="Message"></textarea>
// <button ref="0_5">Send</button>

// Step 2: Fill using refs (more reliable than CSS selectors)
{ "tool": "safari_fill", "arguments": { "ref": "0_1", "value": "Jane Smith" } }
{ "tool": "safari_fill", "arguments": { "ref": "0_2", "value": "jane@example.com" } }
{ "tool": "safari_click", "arguments": { "ref": "0_5" } }
```

## 7. Type real keystrokes

For fields that need keystroke-level input (autocomplete, search-as-you-type):

```json
// Click the search field first
{ "tool": "safari_click", "arguments": { "selector": "input[type='search']" } }

// Type character by character with events
{ "tool": "safari_type_text", "arguments": { "text": "safari mcp", "selector": "input[type='search']" } }

// Press Enter to search
{ "tool": "safari_press_key", "arguments": { "key": "Enter" } }
```

**Expected output:** Each character is typed with keydown/keypress/keyup events, triggering autocomplete suggestions. All keyboard input is JavaScript-based, so it works regardless of the system keyboard layout.
