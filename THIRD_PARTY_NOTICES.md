# Third-party notices

Parts of this software are adapted from **infinitary**, commit `97945c37b100fcf16ac890f5acf8588dde02a199`, under the MIT License below. Each entry names our file, the source file it adapts and what was taken.

| Our file | Source (infinitary @ 97945c37) | Adapted |
|---|---|---|
| `src/shared/envelope.ts` (`neutralizeTags`) | `src/shared/servedFrame.ts` (`neutralizeFrameMarks`) | The rule that a body can never carry the frame's own boundary, and the count of what was neutralized; our boundary is a visible `<office` tag with its look-alikes, theirs an invisible mark |
| `src/shared/office-tools.ts` (`OfficeTool`, `runTool`) | `src/core/session/tools.ts` (`BoundTool`, `boundTool`, `ToolOutput`) | The shape of a tool bound to what it runs on (name, description, TypeBox parameters typing its run, a text result) and turning a validation failure into a result the model reads; our tools call the office's agent API and are picked by role and team feature |

## MIT License (infinitary)

```
MIT License

Copyright (c) 2026 Infinitary Labs, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
