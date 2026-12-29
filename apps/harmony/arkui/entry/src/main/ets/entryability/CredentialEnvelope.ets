import { cryptoFramework } from '@kit.CryptoArchitectureKit'
import { util } from '@kit.ArkTS'

const label: string = 'BiliScript:credentials:v2:'
const alphabet: string = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const utf8 = util.TextEncoder.create('utf-8')

async function derive(code: string): Promise<cryptoFramework.DataBlob> {
  if (!/^[A-Z2-7]{12}$/.test(code)) {
    throw new Error('接收码无效')
  }
  const params: cryptoFramework.PBKDF2Spec = {
    algName: 'PBKDF2',
    password: code,
    salt: utf8.encodeInto(label + 'kdf'),
    iterations: 600000,
    keySize: 16
  }
  return cryptoFramework.createKdf('PBKDF2|SHA256').generateSecret(params)
}

export async function createReceiver(): Promise<string> {
  const random = await cryptoFramework.createRandom().generateRandom(12)
  let code = ''
  for (let i = 0; i < random.data.length; i++) {
    code += alphabet.charAt(random.data[i] & 31)
  }
  random.data.fill(0)
  const key = await derive(code)
  try {
    const digest = cryptoFramework.createMd('SHA256')
    await digest.update({ data: utf8.encodeInto(label + 'fingerprint') })
    await digest.update(key)
    const fingerprint = (await digest.digest()).data
    let formatted = ''
    for (let i = 0; i < 6; i++) {
      if (i > 0 && i % 2 === 0) {
        formatted += '-'
      }
      formatted += fingerprint[i].toString(16).padStart(2, '0').toUpperCase()
    }
    return code + ':' + formatted
  } finally {
    key.data.fill(0)
  }
}

export async function openCredentialEnvelope(code: string, qr: string): Promise<string> {
  if (qr.length > 2331 || !/^BS2:[A-Za-z0-9_-]+$/.test(qr)) {
    throw new Error('二维码格式无效')
  }
  const base64 = new util.Base64Helper()
  const encoded = qr.substring(4)
  const data = base64.decodeSync(encoded, util.Type.BASIC_URL_SAFE)
  if (data.length <= 28 || base64.encodeToStringSync(data, util.Type.BASIC_URL_SAFE).replace(/=+$/, '') !== encoded) {
    throw new Error('二维码长度或编码无效')
  }
  const params: cryptoFramework.GcmParamsSpec = {
    algName: 'GcmParamsSpec',
    iv: { data: data.slice(0, 12) },
    aad: { data: utf8.encodeInto(label + 'qr') },
    authTag: { data: data.slice(-16) }
  }
  const raw = await derive(code)
  try {
    const key = await cryptoFramework.createSymKeyGenerator('AES128').convertKey(raw)
    try {
      const cipher = cryptoFramework.createCipher('AES128|GCM|NoPadding')
      await cipher.init(cryptoFramework.CryptoMode.DECRYPT_MODE, key, params)
      const plaintext = await cipher.doFinal({ data: data.slice(12, -16) })
      try {
        return util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(plaintext.data)
      } finally {
        plaintext.data.fill(0)
      }
    } finally {
      key.clearMem()
    }
  } finally {
    raw.data.fill(0)
  }
}
