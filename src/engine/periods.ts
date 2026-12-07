const dayMs = 86400000

export const durationDays = (start: string, end: string) => Math.round((Date.parse(end) - Date.parse(start)) / dayMs) + 1
export const nextDay = (day: string) => new Date(Date.parse(day) + dayMs).toISOString().slice(0, 10)
export const isQuarter = (days: number) => days >= 75 && days <= 106
export const isYear = (days: number) => days >= 350 && days <= 380
