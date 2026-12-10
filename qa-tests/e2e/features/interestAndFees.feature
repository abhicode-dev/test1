@unSecure @interestAndFees
Feature: Interest Supression

   Scenario: Customer is holding in order credit card and select Yes for interest suppression question and yes for in order credit card
      Given the colleague has navigated to "interest and fees" section for a "Credit Card Pre Arrears" account
      Then interest suppression question appears on Interest suprresion page
      And the colleague is selecting Yes for interestPauseQuestion
      Then a inorder credit card will appear with yes and no button for "Credit Card Pre Arrears" account
      When customer select Yes for in order credit card for "Credit Card Pre Arrears"
      Then monthly payment of credit card will not appear on your budget page and credit card will be available for treatment

   Scenario: Customer is holding in order credit card and select Yes for interest suppression question
      Given the colleague has navigated to "interest and fees" section for a "Credit Card Pre Arrears" account
      Then interest suppression question appears on Interest suprresion page
      And the colleague is selecting Yes for interestPauseQuestion
      Then a inorder credit card will appear with yes and no button for "Credit Card Pre Arrears" account
      When customer select No for in order credit card for "Credit Card Pre Arrears"
      Then monthly payment of credit card will appear on your budget page and credit card will not be available for treatment monthly payment should be included in budget

   Scenario: Customer is holding in order credit card and select No for interest suppression question
      Given the colleague has navigated to "interest and fees" section for a "Credit Card Pre Arrears" account
      Then interest suppression question appears on Interest suprresion page
      When the colleague is selecting No for interestPauseQuestion
      Then a inorder credit card will not appear with yes and no button for "Credit Card Pre Arrears" account

   Scenario: Customer is holding pca with monthly fee and selecting yes for changeaccount question
      Given the colleague has navigated to "interest and fees" section for a "PCA with monthly fee" account
      Then changeAccount question will appear
      And the colleague is selecting Yes for changeAccount question
      Then colleague navigate to Add action or account page
      When customer completes and clicks on save button
      Then navigate back to interest and fees page and by default yes button is selected

   Scenario: Customer is holding pca with monthly fee and selecting No for changeaccount question
      Given the colleague has navigated to "interest and fees" section for a "PCA with monthly fee" account
      Then changeAccount question will appear
      And the colleague is selecting Yes for changeAccount question
      Then colleague navigate to Add action or account page
      When customer completes and clicks on cancel button
      Then naviagate back to interest and fees page and by default no button is selected

   Scenario: Customer is holding Linked account of in order credit cards and select No for interest suppression question
      Given the colleague has navigated to "interest and fees" section for a "Linked Credit Card Pre Arrears" account
      Then interest suppression question appears on Interest suprresion page
      And the colleague is selecting Yes for interestPauseQuestion
      And customer select No for in order credit card1 and select Yes of in order credit card2 "Linked Credit Card Pre Arrears" account
      Then monthly payment of credit card1 will appear on your budget page and credir card2 will be included in treatement for "Linked Credit Card Pre Arrears"

   Scenario Outline: Banner Text is verified
      Given the colleague has navigated to "interest and fees" section for a "<TestAccounts>" account
      Then bannertext of account matches with "<ElementsXpath>" having "<jsonObject>"

      Examples:
         | TestAccounts            | ElementsXpath | jsonObject                                |
         | PCA with  monthly fee   | key-notes     | pcaWithMonthlyFeeKeyNotes                 |
         | Credit Card Pre Arrears | key-notes     | creditCardKeyNotes                        |
         | Loan Pre Arrears        | banners       | bannerForAccountsOtherThanPCAOrCreditCard |
         # | Credit Card Pre Arrears Mcwe | key-notes | masterCardWorldEliteKeyNotes |
