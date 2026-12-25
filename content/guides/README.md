# Maintaining guide links

Guides are unlisted. Existing bookmarks still open without sign-in. Keep slugs,
section headings, and image paths stable.

Edit the Markdown here and keep [the registry](../../features/help/guides.ts)
in sync. The layout supplies the title. Use plain `##` headings for section
links and root-relative `/guides/…` URLs. Match the labels in the app and
explain what the reader can do. Keep implementation details in
[the maintainer references](../../docs/).

For screenshots, use the Dracula theme and fictional data. Save optimized WebP
images at twice the display size in `public/guides/images/`. Include alt text
and a quoted caption. Update the dimensions in
[the renderer](../../features/help/components/help-markdown.tsx).

Run `bun test features/help/tests`. Verify changed links and images while signed
out at phone and desktop widths.
