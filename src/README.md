# Extension modules

## Overview

These browser modules connect SillyTavern's chat and settings to a shared filtering and layer selection pipeline. The settings panel and export dialog use that pipeline for Markdown, HTML, and PDF.

## Interface

| Module | Contract |
| --- | --- |
| [settings.js](./settings.js) | `initSettings`, `saveSettings`, and `syncPresetConfigs` manage shared settings and per-preset rule configuration. [src/settings.js:settings] |
| [rules.js](./rules.js) | `scanChatState` discovers rules and tags and builds layers. `parseMessage` returns `cleanText`, `collapsedBlocks`, and `widgets`. [src/rules.js:scanChatState] [src/rules.js:parseMessage] |
| [range.js](./range.js) | `exportRangeState` tracks selections. `getExportLayers` returns the selected layers and applies the user-message filter. [src/range.js:exportRangeState] [src/range.js:getExportLayers] |
| [fonts.js](./fonts.js) | `buildHtmlFontConfigAsync` supplies font families and CSS. `buildPdfFontConfigAsync` also supplies PDF font metadata and optional font bytes. [src/fonts.js:buildFontConfigForTargetAsync] |
| [themes.js](./themes.js) | `HTML_THEME_PRESETS` provides preset palettes. `detectTavernThemeColors` samples the live theme, and `buildHtmlThemeCssRule` serializes palette variables. [src/themes.js:HTML_THEME_PRESETS] [src/themes.js:detectTavernThemeColors] [src/themes.js:buildHtmlThemeCssRule] |
| [export-md.js](./export-md.js) | `exportAsMarkdown` downloads filtered messages with sender headings and separators. [src/export-md.js:exportAsMarkdown] |
| [export-html.js](./export-html.js) | `exportAsHtml` downloads an HTML document with inline styling and reader controls. `resolveAvatarUrlForMessage` and `fetchAvatarDataUrl` also serve the PDF exporter. [src/export-html.js:exportAsHtml] [src/export-html.js:resolveAvatarUrlForMessage] [src/export-html.js:fetchAvatarDataUrl] |
| [export-pdf.js](./export-pdf.js) | `exportAsPdf` lays out selected turns and downloads a mobile portrait vector PDF. [src/export-pdf.js:exportAsPdf] [src/export-pdf.js:buildVectorPdfBinary] |
| [pdf-font.js](./pdf-font.js) | Font helpers measure text, prepare parsed or traced TrueType subsets, and produce PDF font width and Unicode mapping data. [src/pdf-font.js:createFontMeasurer] [src/pdf-font.js:buildParsedTrueTypeSubset] [src/pdf-font.js:buildTracedTrueTypeSubset] [src/pdf-font.js:buildPdfWidthArray] [src/pdf-font.js:buildToUnicodeCMap] |
| [ui.js](./ui.js) | `mountExtensionSettingsPanel` mounts settings, `showExportDialog` opens the export popup, and `updateWandVisibility` manages the wand shortcut. [src/ui.js:mountExtensionSettingsPanel] [src/ui.js:showExportDialog] [src/ui.js:updateWandVisibility] |
| [updater.js](./updater.js) | `checkRemoteVersion` reports update availability and `triggerExtensionUpdate` asks the host to update the extension. [src/updater.js:checkRemoteVersion] [src/updater.js:triggerExtensionUpdate] |
| [utils.js](./utils.js) | Shared escaping, color math, and Blob-backed downloads. [src/utils.js:escapeHtml] [src/utils.js:escapeAttr] [src/utils.js:escapeRegExp] [src/utils.js:blendRgbaOverRgb] [src/utils.js:downloadFile] |

## Invariants

- Initialization merges stored settings with defaults into the shared object and normalizes legacy divider and PDF options. New preset configurations copy action maps from the most recently updated preset with a matching normalized base name, when one exists. [src/settings.js:initSettings] [src/settings.js:syncPresetConfigs]
- The scan excludes system messages. Leading non-user messages form opening layer 0, and each user message starts a new numbered layer. [src/rules.js:scanChatState] [src/rules.js:buildChatLayers]
- Active regex scripts are collected in preset, character, and global order. Discovery respects disabled scripts and group state. [src/rules.js:getActiveRegexScripts]
- Preset rules read their action from the active preset. Character and global rules read shared actions. If the applicable map has no entry, a matching legacy `selectedRegexIds` key selects `apply`. The key is the script ID, or `scriptName_findRegex` for scripts without an ID. Otherwise, cleanup rules with an effective depth limit default to `keep` and all other rules default to `apply`. [src/rules.js:getRuleKey] [src/rules.js:getRuleAction]
- Tags found in assistant messages use the active preset’s tag action first, then the shared action. User-only tags read the shared action directly. When neither map supplies an action, the tag type and name determine the default, with `htmlWidgetMode` controlling raw HTML blocks. [src/rules.js:getTagAction]
- Switching chats selects all available layers. Rescanning the same chat prunes invalid selections and preserves an explicit clear. Export can omit user messages and drops layers left empty by the filter. [src/range.js:syncExportRangeWithChat] [src/range.js:getExportLayers]
- The panel and popup share selection state. Range inputs select a contiguous interval, and layer checkboxes can select individual layers. HTML and PDF appearance settings are independent and the UI offers a copy action. [src/ui.js:syncLayerInputsUI] [src/ui.js:bindFilterControlEvents]
- Markdown parsing omits collapsed content and the exporter removes widget placeholders. HTML renders widget placeholders as inline `srcdoc` frames. [src/rules.js:parseMessage] [src/export-md.js:exportAsMarkdown] [src/rules.js:formatContentWithWidgets]
- PDF uses 375 × 667 point portrait pages in paged mode and variable-height layer pages in continuous mode. Folded content can be hidden, included inline, or moved to an appendix. The optional table of contents links to layers and the appendix when present. Footer links return to the table of contents. Appendix note markers link to individual notes, and each note links back to its source layer even when the table of contents is disabled. [src/export-pdf.js:exportAsPdf] [src/export-pdf.js:buildVectorPdfBinary]
- PDF converts retained widgets into selectable text lines. Extraction removes scripts, controls and elements identified as hidden before collecting text in document order. [src/export-pdf.js:extractWidgetStructuredLines]
- Direct PDF font subsetting requires TrueType outlines and uses the first face of a TrueType collection. If a required glyph is missing or composite, the exporter tries to trace the glyphs for that font resource using Canvas. If neither path yields a subset, it uses a CJK CID font. [src/pdf-font.js:parseTrueTypeFont] [src/pdf-font.js:buildParsedTrueTypeSubset] [src/export-pdf.js:preparePdfFontResource]

## Side Effects

- The panel and wand shortcut modify the host DOM. Settings edits save through SillyTavern's debounced settings API. [src/ui.js:mountExtensionSettingsPanel] [src/ui.js:updateWandVisibility] [src/ui.js:bindFilterControlEvents] [src/settings.js:saveSettings]
- Scanning can initialize stored rule actions and report settings mutations to the UI. Range synchronization updates the shared in-memory selection. [src/rules.js:scanChatState] [src/ui.js:renderUnifiedRulesList] [src/range.js:syncExportRangeWithChat]
- Font tracking wraps the browser's `FontFace` constructor. Font resolution can read the HM font database and fetch font assets. Custom PDF font bytes can be stored in IndexedDB and loaded into the live document. [src/fonts.js:installFontFaceTracker] [src/fonts.js:readHmFontFilesDb] [src/fonts.js:fetchFontFamilyFromCssUrl] [src/fonts.js:tryFetchDirectFontBytes] [src/fonts.js:saveCustomPdfFontFile] [src/fonts.js:clearCustomPdfFontFile] [src/fonts.js:ensurePdfFontLoadedInDom]
- HTML and PDF can fetch avatars for embedding. Exports start a browser download through a temporary Blob URL. Exported HTML can reference online font stylesheets. [src/export-html.js:fetchAvatarDataUrl] [src/export-html.js:exportAsHtml] [src/export-pdf.js:exportAsPdf] [src/utils.js:downloadFile] [src/fonts.js:appendFallbackOnlineFontImport]
- Version checks fetch the installed manifest and query SillyTavern's extension API, with a remote manifest fallback. The update action posts to the host API and reloads the page after success. [src/updater.js:checkRemoteVersion] [src/updater.js:triggerExtensionUpdate]

## Verification

Run the [system verification commands](../README.md#system-verification) from the repository root.
