import type { Concept } from './domain.ts'

export const assets = ['Assets'] as const
export const cash = ['CashAndCashEquivalentsAtCarryingValue', 'CashAndCashEquivalents'] as const
export const cashFlowCash = [
  'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents',
  'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalentsIncludingDisposalGroupAndDiscontinuedOperations',
  ...cash,
] as const
export const restrictedTotal = [
  'RestrictedCashAndCashEquivalents', 'RestrictedCashAndCashEquivalentsAtCarryingValue', 'RestrictedCash',
] as const
export const restrictedCurrent = ['RestrictedCashCurrent', 'RestrictedCashAndCashEquivalentsCurrent'] as const
export const restrictedNoncurrent = ['RestrictedCashNoncurrent', 'RestrictedCashAndCashEquivalentsNoncurrent'] as const
export const netIncome = ['NetIncomeLoss', 'ProfitLoss'] as const
export const totalEquity = ['StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest', 'StockholdersEquity'] as const
export const temporaryEquity = [
  'TemporaryEquityCarryingAmountAttributableToParent',
  'TemporaryEquityRedemptionValue', 'TemporaryEquityCarryingAmount',
] as const
export const redeemableNci = ['RedeemableNoncontrollingInterestEquityCarryingAmount', 'RedeemableNoncontrollingInterestEquityFairValue'] as const
export const revenues = ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet', 'RevenueFromContractWithCustomerIncludingAssessedTax'] as const
export const operatingCash = ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations'] as const

export const reclassAccounts = [
  'AccountsReceivableNetCurrent', 'AccountsNotesAndOtherReceivablesNetCurrent',
  'PrepaidExpenseAndOtherAssetsCurrent', 'PrepaidExpenseCurrent',
  'OtherAssetsCurrent', 'InventoryNet', 'ShortTermInvestments', 'MarketableSecuritiesCurrent',
  'DebtSecuritiesAvailableForSaleExcludingAccruedInterestCurrent',
] as const

export const concepts = [
  ...assets, 'AssetsCurrent', 'AssetsNoncurrent',
  'Liabilities', 'LiabilitiesCurrent', 'LiabilitiesNoncurrent', 'LiabilitiesAndStockholdersEquity',
  ...totalEquity, 'MinorityInterest', ...temporaryEquity, ...redeemableNci,
  ...cashFlowCash, ...restrictedTotal, ...restrictedCurrent, ...restrictedNoncurrent,
  ...netIncome, ...revenues, 'OperatingIncomeLoss', ...operatingCash, ...reclassAccounts,
] as const

export function tag(local: string): Concept {
  return `us-gaap:${local}`
}
