
the branch online is the one we deploy to production, manually.

the branch testing is where sometimes we make changes to test. we can deploy to testing.restofus-tool.pages.dev from here, with a script.


don't commit or push unless asked for

don't add comments

don't build and test unless asked for

always build before deploying

do not use computer use or playwright unless specifically asked


CSS instructions

- Keep application CSS in `src/page/css/`. Do not add application styles to `src/shaderlibrary/style.css` or other library/vendor stylesheets.
- Before adding CSS, check whether the existing HTML elements and classes already provide the needed layout and styling. Prefer normal semantic HTML elements and the existing shared styles over adding new selectors.
- Put design tokens, fonts, colors, spacing, sizing variables, and other global values in `src/page/css/variables.css`.
- Put page-level structure and geometry in `src/page/css/layout.css`: shells, columns, rows, panels, positioning, sizing, flex/grid relationships, overflow, and responsive layout.
- Put reusable native-element defaults in `src/page/css/elements.css`: body and text defaults, headings, links, buttons, inputs, selects, textareas, labels, forms, tables, and other shared HTML element styling. Only add to this file when the rule is genuinely shared across the application.
- Put feature-specific or reusable UI styling in `src/page/css/components.css`: named components, controls, menus, timelines, editors, panels, overlays, and their states. Keep selectors scoped to the component and follow the existing naming patterns.
- Keep icon definitions and icon-specific rules in `src/page/css/icons.css`. Do not place general UI styling there.
- Use existing variables for colors, typography, spacing, borders, radii, and dimensions. Do not introduce one-off values when an existing token or normal element style is sufficient.
- Do not create a new stylesheet for a local fix. If a rule is truly necessary, place it in the one existing file whose responsibility matches it; use a component rule as the last resort before changing shared element defaults.
- Add to `elements.css` only when a behavior or visual rule must apply to a normal HTML element throughout the application. Prefer a component class when the rule belongs to one feature.
- Avoid inline styles and page-specific style blocks. Prefer existing classes, attributes, semantic elements, and state classes already used by the application.
- When a new style is unavoidable, first reuse or extend an existing class and keep the change minimal so the established visual language remains consistent.
