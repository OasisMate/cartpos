const ONES = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
  'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen']
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']
const SCALES = ['', 'Thousand', 'Million', 'Billion', 'Trillion']

function below100(n: number): string {
  if (n < 20) return ONES[n]
  const t = TENS[Math.floor(n / 10)]
  return n % 10 ? `${t}-${ONES[n % 10]}` : t
}

function below1000(n: number): string {
  const parts: string[] = []
  if (n >= 100) parts.push(`${ONES[Math.floor(n / 100)]} Hundred`)
  if (n % 100) parts.push(below100(n % 100))
  return parts.join(' ')
}

function integerWords(n: number): string {
  if (n === 0) return 'Zero'
  const parts: string[] = []
  let scale = 0
  while (n > 0) {
    const chunk = n % 1000
    if (chunk) parts.unshift(`${below1000(chunk)}${SCALES[scale] ? ' ' + SCALES[scale] : ''}`)
    n = Math.floor(n / 1000)
    scale++
  }
  return parts.join(' ')
}

/** International system (Thousand, Million). Paisa shown only when non-zero. */
export function amountInWords(amount: number): string {
  const total = Math.round(Math.abs(Number.isFinite(amount) ? amount : 0) * 100)
  const rupees = Math.floor(total / 100)
  const paisa = total % 100
  let out = `Rupees ${integerWords(rupees)}`
  if (paisa) out += ` and ${below100(paisa)} Paisa`
  return `${out} only`
}
