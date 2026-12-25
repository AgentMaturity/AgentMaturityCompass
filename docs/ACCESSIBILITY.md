# Accessibility

The console, offline report and CLI use English. The language selector in the website playground applies to that playground alone.

The engineering review took place on 2026-06-16. The [public accessibility statement](https://agentmaturity.co/accessibility.html) records a separate review on 2026-11-15.

AMC aims to make the CLI, website, generated dashboard, and local Studio usable for keyboard-only users, screen-reader users, low-vision users, and users who disable terminal color.

## Standards Target

- Website and generated dashboard: WCAG 2.2 AA-aligned checks, including text contrast, visible focus, skip navigation, and accessible names for chart surfaces.
- CLI: color is supplemental, not the only signal. Use `NO_COLOR=1` or `--no-color` for plain output where supported.
- Generated dashboard: use Settings -> Theme -> High contrast, or cycle the top-right theme control until `HC` appears.
- Generated dashboard heatmaps: score, target, gap, and confidence are exposed as visible text plus ARIA grid, gridcell, selected-state, and meter values; color is supplemental.
- Evidence: accessibility fixes should be backed by repeatable tests, not only visual inspection.

External standards used for this review:

- W3C WCAG 2.2 Success Criterion 1.4.1 Use of Color: https://www.w3.org/TR/WCAG22/#use-of-color
- W3C WCAG 2.2 Success Criterion 1.4.3 Contrast (Minimum): https://www.w3.org/TR/WCAG22/#contrast-minimum
- W3C WCAG 2.2 Success Criterion 4.1.2 Name, Role, Value: https://www.w3.org/TR/WCAG22/#name-role-value
- W3C WAI Accessibility Statement guidance: https://www.w3.org/WAI/planning/statements/
- WAI-ARIA accessible name guidance: https://www.w3.org/TR/accname-1.2/

## Read the console your way

Open your picture menu, choose **Settings**, then **Look and reading**. Your choices count at once. They stay with your account, or in this browser when you have no account. Nothing of the look goes into a record.

A page that you print or keep as a PDF has dark words on white, also when AMC is dark. Parts that scroll are open, and the bars are gone. When a box is open, only that box is printed. Warnings stay. A printed page is not the record. The file for an auditor comes from the case file on the page **Evidence**.

- **Text size** makes every page of the console larger or smaller, in five steps from 90 to 150 per cent. AMC also follows the standard text size of your browser. In a narrow window the text grows less, so that nothing is cut. The zoom keys of the browser still work, and both count together.
- **Colour of AMC** gives the console another colour: teal, blue, violet, pink or grey. Amber still means that something waits, and red still means stop. The sign and the seal of AMC stay green.
- **Stronger contrast** (Pro) makes words and lines stand out more in AMC alone. **Like your computer** follows the wish that you set for the whole computer.
- **Letters** (Pro) are the ones of your computer, or letters with serifs. In **A font of your own** you write the name of a font that is on your computer, for example OpenDyslexic. The name can have letters, digits, spaces, dots and hyphens. AMC says below the field whether your browser has it. Some browsers hide the fonts that you installed yourself. AMC never loads a font from the web.
- **Width of an answer** (Pro) makes a chat wide, for tables and code, or narrow, for short lines.
- **Lists and tables** (Pro) can be tight, so that more lines stand on the screen. Buttons keep their size.
- **What a screen reader says of an answer** (Pro) is the whole answer when it is complete, **Each part as it comes**, or **Only that it is there** with the number of paragraphs. When you hear parts, code is named with its number of lines and a table is read row by row. A stop and a mistake are always said.
- **Order of a date** and **Clock** (Pro) decide how the pages write a day and a time. At the start they follow your computer. The month is always a word, or the year stands first, so nobody can mix up day and month. Times use the time zone of your computer. Signed records keep their exact world time.
- **Easy to tell apart**, in the same list, is for people who mix up red and green. Good is blue, waiting is yellow, and stop is orange in the dark look and brown in the light one.

## Current Support

- Static website pages include skip links and keyboard focus-visible styling.
- Website hero canvas is decorative and marked `aria-hidden="true"`.
- Playground and generated console chart canvases expose `role="img"` plus descriptive `aria-label` text.
- Generated dashboard secondary text on dark backgrounds uses a higher-contrast token than the previously flagged `rgba(244,244,245,.55)`.
- Generated dashboard onboarding traps keyboard focus while open and restores focus when closed.
- Generated dashboard question heatmap rows include visible maturity level, gap, and confidence labels, plus ARIA grid semantics and confidence meters.
- The Playwright accessibility suite uses `@axe-core/playwright` for the core static pages.
- The Studio accessibility workflow signs in to an isolated local workspace in Chromium and checks every console route, including the dashboard redirect. It fails on serious or critical axe findings, landmark and heading-order problems, and targets smaller than 24 by 24 CSS pixels on Records, Users, Build an agent and Home at 375 pixels wide. A radio inside a picture card uses the whole label as its tap target. The check covers the initial page state and cannot establish WCAG conformance or screen reader usability.
- Run `AMC_PUBLIC_TASK_BROWSER=1 pnpm exec vitest run --maxWorkers=1 tests/console/consoleAccessibility.test.ts` after building and installing Chromium.

## Known Limitations

- Interactive terminal prompts depend on the user's terminal and screen reader support.
- Some generated reports include dense tables and code blocks that may require additional screen-reader review with real data.
- Automated axe checks do not replace manual keyboard and assistive-technology testing.

## Feedback

Open an issue at https://github.com/AgentMaturity/AgentMaturityCompass/issues with:

- Page, command, or generated artifact path.
- Assistive technology and browser or terminal used.
- Expected result and actual result.
- Screenshot, terminal output, or axe report when available.

Accessibility findings should be treated as product defects and should include a regression test where practical.
