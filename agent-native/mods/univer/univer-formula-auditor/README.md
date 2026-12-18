# Univer: Formula Auditor & Precedent Highlighter

When a total looks wrong, turn on **Audit Formulas** in Univer Sheets and select the formula. The panel shows the calculation alongside the sheet. Change an input and select the formula again to check the new result.

- Green marks the cells and ranges the formula reads. Orange marks formulas that directly use its result.
- Choose an address to select that range, even on another sheet. Select a formula to continue tracing. Selecting a plain value hides the panel.
- Close the panel or turn off **Audit Formulas** to clear all highlights. Removing the mod restores the original ribbon. The auditor never writes values, formats, or settings to the workbook.

The panel uses Univer’s local dependency graph. It lists direct references in the workbook and highlights up to 64 per group on the current sheet. It shows up to 24 distinct scalar steps. An expression that needs its surrounding formula or returns an array may have no separate step. The final value comes from the cell.

Built for the pinned Univer Sheets 1.6.3 edition. Licensed under Apache 2.0, as described in [SOURCE.md](../SOURCE.md).
