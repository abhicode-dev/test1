# Interest and Fees — Cucumber feature + UI hooks

`features/interestAndFees.feature` is the Gherkin test for the Interest & Fees and Budget screens.
It keeps the original step wording (typos included) so it can be bound to step definitions as-is.
`testData.json` holds the expected banner text that the `Scenario Outline` reads through `<jsonObject>`.

## How a WebdriverIO + Cucumber step maps to the app

The screens expose stable `data-testid` attributes. Select them with `$('[data-testid="..."]')`.

| Gherkin step (summary) | Locator / action |
|---|---|
| navigated to "interest and fees" for a `<type>` account | Click nav **Interest & Fees**, choose the account in `account-select` (`#<id> · <type>`) |
| interest suppression question appears | `interest-pause-question` is displayed |
| selecting Yes / No for interestPauseQuestion | click `interestPause-yes` / `interestPause-no` |
| in order credit card appears with yes and no button | `inOrder-1-yes` and `inOrder-1-no` are displayed (`inOrder-2-*` for the second linked card) |
| in order credit card will not appear | `inOrder-1-yes` does not exist |
| select Yes / No for in order credit card | click `inOrder-<n>-yes` / `inOrder-<n>-no` |
| payment will (not) appear on your budget page | Click nav **Budget**; look for `budget-item` rows (`data-label="<account type> · Card <n>"`) |
| credit card will (not) be available for treatment | `treatment-item` rows on the Budget page, or the chip `card-<n>-treatment` |
| changeAccount question will appear | `change-account-question` is displayed |
| selecting Yes for changeAccount question | click `changeAccount-yes` → `add-action-page` opens |
| clicks on save / cancel button | click `addAction-save` / `addAction-cancel` |
| by default yes / no button is selected | `changeAccount-yes` / `changeAccount-no` has `aria-pressed="true"` |
| bannertext matches "`<ElementsXpath>`" having "`<jsonObject>`" | text of `[data-testid="key-notes"]` or `[data-testid="banners"]` equals `testData.json[<jsonObject>]` |

Seeded demo accounts (`npm run seed`): customer 1 has a Credit Card Pre Arrears and a Linked Credit Card
Pre Arrears account; customer 2 has a PCA with monthly fee and a Loan Pre Arrears account.
The "Loan Pre Arrears" and "Credit Card Pre Arrears" example rows therefore work without extra setup.

## Not included
WebdriverIO config and step definitions are not part of this project yet. Start with
`npm init wdio@latest` in this folder, choose Cucumber, and implement the steps using the table above.
