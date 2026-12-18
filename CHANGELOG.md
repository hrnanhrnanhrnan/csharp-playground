# Change Log

All notable changes will be documented here.

## [2.0.0] - Unreleased

### Upgrading from 1.x

Use VS Code 1.110 or later and the .NET 10 runtime. Install the .NET 10 SDK to create playgrounds. Choose **Continue Playground** to keep your existing `Program.cs`, then save an edit or use **Run Playground**.

### Object previews

- Restored object values alongside runtime types such as `<User>`. Snapshots include public auto-properties and instance fields without invoking custom getters.
- Added theme colors for nested objects and fixed the order of inline segments so parent and child values stay together.
- Added indented hover details with C# highlighting, braces on separate lines and type labels at every level.
- Preserved characters such as å, ä and ö in strings and character literals. Cycles and large values have bounded previews.

### Execution and editor changes

- Replaced shared inlay results with revision-checked editor decorations and source diagnostics.
- Replaced the HTTP analyzer and duplicate terminal watcher with a bundled .NET 10 worker. VS Code 1.110 or newer is required.
- Capture values as statements execute and preserve managed console formatting and partial output on errors.
- Added Run, Cancel, Show Output, change/manual modes, timeouts and trace settings. Save includes Auto Save.
- Continue preserves the existing playground. New asks before resetting source. Trust and an explicit session are required, and opening a window never runs code.
- F5 now opens the playground directly in the Extension Development Host so local debugging uses the development build.

## [1.0.0] - [1.0.6]

- Initial release and minor text adjustments in each version up to and including 1.0.6.
