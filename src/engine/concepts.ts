import type { Concept } from './domain.ts'

export const assets = ['Assets'] as const
export const cash = ['CashAndCashEquivalentsAtCarryingValue', 'CashAndCashEquivalents'] as const
export const cashFlowRestrictedCash = [
  'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents',
  'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalentsIncludingDisposalGroupAndDiscontinuedOperations',
] as const
export const cashFlowCash = [...cashFlowRestrictedCash, ...cash] as const
export const restrictedTotal = ['RestrictedCash', 'RestrictedCashAndCashEquivalents'] as const
export const restrictedCurrent = [
  'RestrictedCashCurrent', 'RestrictedCashAndCashEquivalentsCurrent', 'RestrictedCashAndCashEquivalentsAtCarryingValue',
] as const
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

export const reclassGroups = [
  ['AccountsReceivableNetCurrent', 'AccountsNotesAndOtherReceivablesNetCurrent'],
  ['PrepaidExpenseAndOtherAssetsCurrent', 'PrepaidExpenseCurrent', 'OtherAssetsCurrent'],
  ['ShortTermInvestments', 'MarketableSecuritiesCurrent', 'DebtSecuritiesAvailableForSaleExcludingAccruedInterestCurrent'],
  ['InventoryNet'],
] as const
export const reclassAccounts = reclassGroups.flat()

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
