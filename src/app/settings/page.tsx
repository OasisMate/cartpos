'use client'

import { useState, useEffect } from 'react'
import Image from 'next/image'
import dynamic from 'next/dynamic'
import { useAuth } from '@/contexts/AuthContext'
import { useLanguage } from '@/contexts/LanguageContext'
import { Settings as SettingsIcon, Lock, User, Mail, Phone, CreditCard, Printer, Globe, SlidersHorizontal } from 'lucide-react'
import { formatCNIC } from '@/lib/validation'
import { presetForType, getShopUnits, normalizeUnits } from '@/lib/domain/business-presets'
import { COMMON_TIMEZONES } from '@/lib/utils/timezone'
import { validatePassword } from '@/lib/validation/password'
import { PasswordStrength } from '@/components/ui/PasswordStrength'
import { UserAvatar } from '@/components/ui/UserAvatar'
import { BrandSpinner } from '@/components/ui/BrandSpinner'
import NoteTemplatesManager from '@/components/settings/NoteTemplatesManager'

// Client-only; keeps the cropper library out of the initial settings bundle.
const AvatarCropper = dynamic(
  () => import('@/components/ui/AvatarCropper').then((m) => m.AvatarCropper),
  { ssr: false }
)

export default function SettingsPage() {
  const { user, refreshUser } = useAuth()
  const { language, setLanguage } = useLanguage()
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  
  // Profile form state
  const [profileData, setProfileData] = useState({
    name: '',
    phone: '',
    isWhatsApp: false,
  })
  
  // Profile photo state
  const [avatarFile, setAvatarFile] = useState<File | null>(null)
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null)
  const [uploadingAvatar, setUploadingAvatar] = useState(false)
  // Source image (data URL) currently open in the crop modal, null when closed.
  const [cropSrc, setCropSrc] = useState<string | null>(null)

  // Password form state
  const [passwordData, setPasswordData] = useState({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  })
  const [showPasswordForm, setShowPasswordForm] = useState(false)
  // Settings are split into Account (personal) and Store (shop) sections.
  const [settingsTab, setSettingsTab] = useState<'account' | 'store'>('account')
  // Two-step verification (opt-in email 2FA)
  const [twoFAEnabled, setTwoFAEnabled] = useState(false)
  const [twoFASaving, setTwoFASaving] = useState(false)
  
  // Shop settings state (for STORE_MANAGER only)
  const [shopSettings, setShopSettings] = useState({
    printerName: '',
    autoPrint: false,
    logoUrl: null as string | null,
    receiptHeaderDisplay: 'NAME_ONLY' as 'NAME_ONLY' | 'LOGO_ONLY' | 'BOTH',
    invoicePaper: 'THERMAL_80MM' as 'THERMAL_80MM' | 'A4',
    quotationPaper: 'THERMAL_80MM' as 'THERMAL_80MM' | 'A4',
    cardFeePercent: 0,
    allowCardFeeOverride: false,
    timezone: 'Asia/Karachi',
    // Business-type feature flags
    enableQuotations: true,
    enableServiceCharge: false,
    serviceChargePercent: 0,
    allowServiceChargeOverride: true,
    enableDeliveryCharge: false,
    deliveryChargeMode: 'FIXED' as 'FIXED' | 'PERCENT',
    deliveryChargeDefault: 0,
    deliveryChargePercent: 0,
    removeServiceChargeOnDelivery: true,
    enableUnitSplitting: false,
    enableTradePricing: true,
    requireOpenDrawer: false,
    batchExpiry: false,
    units: [] as string[],
  })
  // Shop's business type (drives which feature sections show). Null until loaded.
  const [businessType, setBusinessType] = useState<string | null>(null)
  // Draft text for adding a new product unit.
  const [newUnit, setNewUnit] = useState('')
  const [logoFile, setLogoFile] = useState<File | null>(null)
  const [logoPreview, setLogoPreview] = useState<string | null>(null)
  const [uploadingLogo, setUploadingLogo] = useState(false)
  const [loadingSettings, setLoadingSettings] = useState(false)
  const [savingSettings, setSavingSettings] = useState(false)
  const [settingsError, setSettingsError] = useState('')
  const [settingsSuccess, setSettingsSuccess] = useState('')
  
  // Check if user is STORE_MANAGER
  const isStoreManager = user?.shops?.some(
    (s) => s.shopId === user?.currentShopId && s.shopRole === 'STORE_MANAGER'
  )

  useEffect(() => {
    if (user) {
      setProfileData({
        name: user.name || '',
        phone: user.phone || '',
        isWhatsApp: user.isWhatsApp || false,
      })
    }
  }, [user])

  // Load current 2FA preference.
  useEffect(() => {
    fetch('/api/me')
      .then((r) => r.json())
      .then((d) => {
        if (typeof d?.user?.twoFactorEnabled === 'boolean') setTwoFAEnabled(d.user.twoFactorEnabled)
      })
      .catch(() => {})
  }, [])

  async function toggleTwoFA(next: boolean) {
    setTwoFASaving(true)
    setError('')
    setSuccess('')
    try {
      const res = await fetch('/api/me/two-factor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to update')
      setTwoFAEnabled(next)
      setSuccess(next ? 'Two-step verification enabled.' : 'Two-step verification disabled.')
    } catch (e: any) {
      setError(e.message || 'Failed to update two-step verification')
    } finally {
      setTwoFASaving(false)
    }
  }

  // Load shop settings if user is STORE_MANAGER
  useEffect(() => {
    async function loadShopSettings() {
      if (!isStoreManager || !user?.currentShopId) return
      
      try {
        setLoadingSettings(true)
        const response = await fetch('/api/shop/settings')
        if (response.ok) {
          const data = await response.json()
          setShopSettings({
            printerName: data.settings?.printerName || '',
            autoPrint: data.settings?.autoPrint || false,
            logoUrl: data.settings?.logoUrl || null,
            receiptHeaderDisplay: data.settings?.receiptHeaderDisplay || 'NAME_ONLY',
            invoicePaper: data.settings?.invoicePaper === 'A4' ? 'A4' : 'THERMAL_80MM',
            quotationPaper: data.settings?.quotationPaper === 'A4' ? 'A4' : 'THERMAL_80MM',
            cardFeePercent: Number(data.settings?.cardFeePercent || 0),
            allowCardFeeOverride: Boolean(data.settings?.allowCardFeeOverride || false),
            timezone: data.settings?.timezone || 'Asia/Karachi',
            enableQuotations: data.settings?.enableQuotations !== false,
            enableServiceCharge: Boolean(data.settings?.enableServiceCharge),
            serviceChargePercent: Number(data.settings?.serviceChargePercent || 0),
            allowServiceChargeOverride: data.settings?.allowServiceChargeOverride !== false,
            enableDeliveryCharge: Boolean(data.settings?.enableDeliveryCharge),
            deliveryChargeMode: (data.settings?.deliveryChargeMode === 'PERCENT' ? 'PERCENT' : 'FIXED'),
            deliveryChargeDefault: Number(data.settings?.deliveryChargeDefault || 0),
            deliveryChargePercent: Number(data.settings?.deliveryChargePercent || 0),
            removeServiceChargeOnDelivery: data.settings?.removeServiceChargeOnDelivery !== false,
            enableUnitSplitting: Boolean(data.settings?.enableUnitSplitting),
            enableTradePricing: data.settings?.enableTradePricing !== false,
            requireOpenDrawer: Boolean(data.settings?.requireOpenDrawer),
            batchExpiry: Boolean(data.settings?.featureConfig?.batchExpiry),
            units: getShopUnits(data.settings?.featureConfig, data.businessType as any),
          })
          setBusinessType(data.businessType ?? null)
          if (data.settings?.logoUrl) {
            setLogoPreview(data.settings.logoUrl)
          }
        }
      } catch (err) {
        console.error('Failed to load shop settings:', err)
      } finally {
        setLoadingSettings(false)
      }
    }
    
    loadShopSettings()
  }, [isStoreManager, user?.currentShopId])

  const handleProfileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value, type, checked } = e.target
    setProfileData((prev) => ({
      ...prev,
      [name]: type === 'checkbox' ? checked : value,
    }))
    setError('')
    setSuccess('')
  }

  const handleProfileSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setError('')
    setSuccess('')

    try {
      const response = await fetch('/api/me', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(profileData),
      })

      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || 'Failed to update profile')
      }

      setSuccess('Profile updated successfully')
      await refreshUser()
      setTimeout(() => setSuccess(''), 3000)
    } catch (err: any) {
      setError(err.message || 'Failed to update profile')
    } finally {
      setSaving(false)
    }
  }

  const handleAvatarChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    // Reset so picking the same file again re-triggers onChange.
    e.target.value = ''
    if (!file) return
    if (!file.type.includes('png') && !file.type.includes('jpeg') && !file.type.includes('jpg')) {
      setError('Only PNG or JPEG images are allowed')
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('File size must be less than 5MB')
      return
    }
    setError('')
    // Open the crop modal with the chosen image; the cropped result becomes the upload.
    const reader = new FileReader()
    reader.onloadend = () => setCropSrc(reader.result as string)
    reader.readAsDataURL(file)
  }

  // Crop modal produced a 256x256 JPEG; stage it for upload and show a preview.
  const handleCropped = (file: File) => {
    setAvatarFile(file)
    setAvatarPreview(URL.createObjectURL(file))
    setCropSrc(null)
  }

  const handleAvatarUpload = async () => {
    if (!avatarFile) return
    setUploadingAvatar(true)
    setError('')
    try {
      const formData = new FormData()
      formData.append('avatar', avatarFile)
      const response = await fetch('/api/me/avatar', { method: 'POST', body: formData })
      const data = await response.json()
      if (!response.ok) {
        throw new Error(data.error || 'Failed to upload photo')
      }
      setAvatarFile(null)
      setAvatarPreview(null)
      setSuccess('Profile photo updated')
      await refreshUser()
      setTimeout(() => setSuccess(''), 3000)
    } catch (err: any) {
      setError(err.message || 'Failed to upload photo')
    } finally {
      setUploadingAvatar(false)
    }
  }

  const handleAvatarRemove = async () => {
    setUploadingAvatar(true)
    setError('')
    try {
      const response = await fetch('/api/me/avatar', { method: 'DELETE' })
      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Failed to remove photo')
      }
      setAvatarFile(null)
      setAvatarPreview(null)
      setSuccess('Profile photo removed')
      await refreshUser()
      setTimeout(() => setSuccess(''), 3000)
    } catch (err: any) {
      setError(err.message || 'Failed to remove photo')
    } finally {
      setUploadingAvatar(false)
    }
  }

  const handlePasswordChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target
    setPasswordData((prev) => ({
      ...prev,
      [name]: value,
    }))
    setError('')
  }

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setError('')
    setSuccess('')

    // Validation (strict policy)
    const pw = validatePassword(passwordData.newPassword)
    if (!pw.ok) {
      setError(`Password must: ${pw.errors.join('; ')}.`)
      setSaving(false)
      return
    }

    if (passwordData.newPassword !== passwordData.confirmPassword) {
      setError('Passwords do not match')
      setSaving(false)
      return
    }

    try {
      const response = await fetch('/api/me/password', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: passwordData.currentPassword,
          newPassword: passwordData.newPassword,
        }),
      })

      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || 'Failed to change password')
      }

      setSuccess('Password changed successfully')
      setPasswordData({
        currentPassword: '',
        newPassword: '',
        confirmPassword: '',
      })
      setShowPasswordForm(false)
      setTimeout(() => setSuccess(''), 3000)
    } catch (err: any) {
      setError(err.message || 'Failed to change password')
    } finally {
      setSaving(false)
    }
  }

  const handleLogoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) {
      if (!file.type.includes('png')) {
        setSettingsError('Only PNG images are allowed')
        return
      }
      if (file.size > 2 * 1024 * 1024) {
        setSettingsError('File size must be less than 2MB')
        return
      }
      setLogoFile(file)
      const reader = new FileReader()
      reader.onloadend = () => {
        setLogoPreview(reader.result as string)
      }
      reader.readAsDataURL(file)
      setSettingsError('')
    }
  }

  const handleLogoUpload = async () => {
    if (!logoFile) return

    setUploadingLogo(true)
    setSettingsError('')
    try {
      const formData = new FormData()
      formData.append('logo', logoFile)

      const response = await fetch('/api/shop/logo', {
        method: 'POST',
        body: formData,
      })

      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || 'Failed to upload logo')
      }

      setShopSettings({ ...shopSettings, logoUrl: data.logoUrl })
      setLogoFile(null)
      setSettingsSuccess('Logo uploaded successfully')
      setTimeout(() => setSettingsSuccess(''), 3000)
    } catch (err: any) {
      setSettingsError(err.message || 'Failed to upload logo')
    } finally {
      setUploadingLogo(false)
    }
  }

  const handleLogoRemove = async () => {
    setUploadingLogo(true)
    setSettingsError('')
    try {
      const response = await fetch('/api/shop/logo', {
        method: 'DELETE',
      })

      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Failed to remove logo')
      }

      setShopSettings({ ...shopSettings, logoUrl: null })
      setLogoPreview(null)
      setLogoFile(null)
      setSettingsSuccess('Logo removed successfully')
      setTimeout(() => setSettingsSuccess(''), 3000)
    } catch (err: any) {
      setSettingsError(err.message || 'Failed to remove logo')
    } finally {
      setUploadingLogo(false)
    }
  }

  const handleShopSettingsSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSavingSettings(true)
    setSettingsError('')
    setSettingsSuccess('')

    try {
      const response = await fetch('/api/shop/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          printerName: shopSettings.printerName,
          autoPrint: shopSettings.autoPrint,
          receiptHeaderDisplay: shopSettings.receiptHeaderDisplay,
          invoicePaper: shopSettings.invoicePaper,
          quotationPaper: shopSettings.quotationPaper,
          cardFeePercent: shopSettings.cardFeePercent,
          allowCardFeeOverride: shopSettings.allowCardFeeOverride,
          timezone: shopSettings.timezone,
          enableQuotations: shopSettings.enableQuotations,
          enableServiceCharge: shopSettings.enableServiceCharge,
          serviceChargePercent: shopSettings.serviceChargePercent,
          allowServiceChargeOverride: shopSettings.allowServiceChargeOverride,
          enableDeliveryCharge: shopSettings.enableDeliveryCharge,
          deliveryChargeMode: shopSettings.deliveryChargeMode,
          deliveryChargeDefault: shopSettings.deliveryChargeDefault,
          deliveryChargePercent: shopSettings.deliveryChargePercent,
          removeServiceChargeOnDelivery: shopSettings.removeServiceChargeOnDelivery,
          enableUnitSplitting: shopSettings.enableUnitSplitting,
          enableTradePricing: shopSettings.enableTradePricing,
          requireOpenDrawer: shopSettings.requireOpenDrawer,
          featureConfig: { batchExpiry: shopSettings.batchExpiry, units: normalizeUnits(shopSettings.units) },
        }),
      })

      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || 'Failed to update shop settings')
      }

      setSettingsSuccess('Settings updated successfully')
      // Refresh session so feature flags (nav visibility, POS toggles) reflect the change.
      await refreshUser()
      setTimeout(() => setSettingsSuccess(''), 3000)
    } catch (err: any) {
      setSettingsError(err.message || 'Failed to update shop settings')
    } finally {
      setSavingSettings(false)
    }
  }

  // Product-unit list management (saved into featureConfig.units on submit).
  const addUnit = () => {
    const u = newUnit.trim()
    if (!u) return
    if (shopSettings.units.some((x) => x.toLowerCase() === u.toLowerCase())) {
      setNewUnit('')
      return
    }
    setShopSettings({ ...shopSettings, units: [...shopSettings.units, u] })
    setNewUnit('')
  }
  const removeUnit = (u: string) => {
    setShopSettings({ ...shopSettings, units: shopSettings.units.filter((x) => x !== u) })
  }

  // Which feature sections to show is driven by the shop's business type (its preset
  // capabilities), OR-ed with whatever is currently enabled so a feature stays visible
  // after a manager toggles it on. This is the general per-business-type model.
  const caps = presetForType(businessType as any)
  const showQuotations = caps.enableQuotations || shopSettings.enableQuotations
  const showRestaurantCharges =
    caps.enableServiceCharge || caps.enableDeliveryCharge ||
    shopSettings.enableServiceCharge || shopSettings.enableDeliveryCharge
  const showUnitSplitting = caps.enableUnitSplitting || shopSettings.enableUnitSplitting
  const showTradePricing = caps.enableTradePricing || shopSettings.enableTradePricing
  const showBatchExpiry = caps.batchExpiry || shopSettings.batchExpiry
  const hasAnyFeature = showQuotations || showRestaurantCharges || showUnitSplitting || showTradePricing || showBatchExpiry

  if (!user) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <BrandSpinner size={44} />
      </div>
    )
  }

  return (
    <div className="max-w-4xl mx-auto py-8">
      <div className="mb-6">
        <h1 className="text-3xl font-bold mb-2 bg-gradient-to-r from-blue-600 to-orange-600 bg-clip-text text-transparent flex items-center gap-3">
          <SettingsIcon className="h-8 w-8 text-blue-600" />
          Settings
        </h1>
        <p className="text-gray-600">Manage your account and preferences</p>
      </div>

      {/* Section tabs: Account (personal) vs Store (shop). Store only for managers. */}
      <div className="mb-6 inline-flex rounded-lg border border-gray-200 bg-white p-1 shadow-sm">
        <button
          type="button"
          onClick={() => setSettingsTab('account')}
          className={`flex items-center gap-1.5 rounded-md px-4 py-2 text-sm font-medium transition-colors ${settingsTab === 'account' ? 'bg-blue-600 text-white' : 'text-gray-600 hover:bg-gray-50'}`}
        >
          <User className="h-4 w-4" /> Account
        </button>
        {isStoreManager && (
          <button
            type="button"
            onClick={() => setSettingsTab('store')}
            className={`flex items-center gap-1.5 rounded-md px-4 py-2 text-sm font-medium transition-colors ${settingsTab === 'store' ? 'bg-blue-600 text-white' : 'text-gray-600 hover:bg-gray-50'}`}
          >
            <SettingsIcon className="h-4 w-4" /> Store
          </button>
        )}
      </div>

      {error && (
        <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg">
          <p className="text-sm text-red-600">{error}</p>
        </div>
      )}

      {success && (
        <div className="mb-4 p-4 bg-green-50 border border-green-200 rounded-lg">
          <p className="text-sm text-green-600">{success}</p>
        </div>
      )}

      {settingsError && (
        <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg">
          <p className="text-sm text-red-600">{settingsError}</p>
        </div>
      )}

      {settingsSuccess && (
        <div className="mb-4 p-4 bg-green-50 border border-green-200 rounded-lg">
          <p className="text-sm text-green-600">{settingsSuccess}</p>
        </div>
      )}

      {/* ===== ACCOUNT (personal) section ===== */}
      {settingsTab === 'account' && (
      <>
      {/* Profile Settings */}
      <div className="bg-white rounded-xl shadow-md border border-gray-200 p-6 mb-6">
        <div className="flex items-center gap-2 mb-4">
          <User className="h-5 w-5 text-blue-600" />
          <h2 className="text-xl font-semibold text-gray-900">Profile Information</h2>
        </div>

        {/* Profile photo */}
        <div className="flex items-center gap-4 mb-6">
          <UserAvatar
            name={user.name}
            imageUrl={avatarPreview ?? user.profileImageUrl}
            className="h-16 w-16 text-2xl"
          />
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap gap-2">
              <label className="inline-flex items-center px-3 py-1.5 text-sm font-medium rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50 cursor-pointer transition-colors">
                Choose photo
                <input
                  type="file"
                  accept="image/png,image/jpeg"
                  onChange={handleAvatarChange}
                  disabled={uploadingAvatar}
                  className="hidden"
                />
              </label>
              {avatarFile && (
                <button
                  type="button"
                  onClick={handleAvatarUpload}
                  disabled={uploadingAvatar}
                  className="inline-flex items-center px-3 py-1.5 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 transition-colors"
                >
                  {uploadingAvatar ? 'Saving...' : 'Save photo'}
                </button>
              )}
              {user.profileImageUrl && !avatarFile && (
                <button
                  type="button"
                  onClick={handleAvatarRemove}
                  disabled={uploadingAvatar}
                  className="inline-flex items-center px-3 py-1.5 text-sm font-medium rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50 transition-colors"
                >
                  Remove
                </button>
              )}
            </div>
            <p className="text-xs text-gray-500">PNG or JPEG, up to 5MB. You can crop after choosing.</p>
          </div>
        </div>

        {cropSrc && (
          <AvatarCropper
            src={cropSrc}
            onCancel={() => setCropSrc(null)}
            onCropped={handleCropped}
          />
        )}

        <form onSubmit={handleProfileSubmit} className="space-y-4">
          <div>
            <label htmlFor="name" className="block text-sm font-medium text-gray-700 mb-2">
              Name <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              id="name"
              name="name"
              value={profileData.name}
              onChange={handleProfileChange}
              required
              disabled={saving}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all disabled:bg-gray-50 disabled:cursor-not-allowed"
            />
          </div>

          <div>
            <label htmlFor="email" className="block text-sm font-medium text-gray-700 mb-2 flex items-center gap-2">
              <Mail className="h-4 w-4" />
              Email
            </label>
            <input
              type="email"
              id="email"
              value={user.email || ''}
              disabled
              className="w-full px-4 py-2 border border-gray-300 rounded-lg bg-gray-50 text-gray-500 cursor-not-allowed"
            />
            <p className="mt-1 text-xs text-gray-500">
              Contact Organization Owner to change your email
            </p>
          </div>

          <div>
            <label htmlFor="phone" className="block text-sm font-medium text-gray-700 mb-2 flex items-center gap-2">
              <Phone className="h-4 w-4" />
              Phone Number
            </label>
            <input
              type="tel"
              id="phone"
              name="phone"
              value={profileData.phone}
              onChange={handleProfileChange}
              placeholder="+923001234567"
              disabled={saving}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all disabled:bg-gray-50 disabled:cursor-not-allowed"
            />
          </div>

          <div>
            <label htmlFor="cnic" className="block text-sm font-medium text-gray-700 mb-2 flex items-center gap-2">
              <CreditCard className="h-4 w-4" />
              CNIC
            </label>
            <input
              type="text"
              id="cnic"
              value={user.cnic ? formatCNIC(user.cnic) : ''}
              disabled
              className="w-full px-4 py-2 border border-gray-300 rounded-lg bg-gray-50 text-gray-500 cursor-not-allowed"
            />
            <p className="mt-1 text-xs text-gray-500">
              Contact Organization Owner to change your CNIC
            </p>
          </div>

          <div className="flex items-center">
            <input
              type="checkbox"
              id="isWhatsApp"
              name="isWhatsApp"
              checked={profileData.isWhatsApp}
              onChange={handleProfileChange}
              disabled={saving}
              className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500 disabled:cursor-not-allowed"
            />
            <label htmlFor="isWhatsApp" className="ml-2 text-sm text-gray-700">
              This phone number is on WhatsApp
            </label>
          </div>

          <div className="pt-4">
            <button
              type="submit"
              disabled={saving}
              className="px-6 py-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>

      {/* Password Change */}
      <div className="bg-white rounded-xl shadow-md border border-gray-200 p-6 mb-6">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <Lock className="h-5 w-5 text-blue-600" />
            <h2 className="text-xl font-semibold text-gray-900">Change Password</h2>
          </div>
          {!showPasswordForm && (
            <button
              onClick={() => setShowPasswordForm(true)}
              className="px-4 py-2 text-blue-600 hover:text-blue-700 font-medium text-sm"
            >
              Change Password
            </button>
          )}
        </div>

        {showPasswordForm && (
          <form onSubmit={handlePasswordSubmit} className="space-y-4">
            <div>
              <label htmlFor="currentPassword" className="block text-sm font-medium text-gray-700 mb-2">
                Current Password <span className="text-red-500">*</span>
              </label>
              <input
                type="password"
                id="currentPassword"
                name="currentPassword"
                value={passwordData.currentPassword}
                onChange={handlePasswordChange}
                required
                disabled={saving}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all disabled:bg-gray-50 disabled:cursor-not-allowed"
              />
            </div>

            <div>
              <label htmlFor="newPassword" className="block text-sm font-medium text-gray-700 mb-2">
                New Password <span className="text-red-500">*</span>
              </label>
              <input
                type="password"
                id="newPassword"
                name="newPassword"
                value={passwordData.newPassword}
                onChange={handlePasswordChange}
                required
                minLength={10}
                disabled={saving}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all disabled:bg-gray-50 disabled:cursor-not-allowed"
              />
              <PasswordStrength value={passwordData.newPassword} />
            </div>

            <div>
              <label htmlFor="confirmPassword" className="block text-sm font-medium text-gray-700 mb-2">
                Confirm New Password <span className="text-red-500">*</span>
              </label>
              <input
                type="password"
                id="confirmPassword"
                name="confirmPassword"
                value={passwordData.confirmPassword}
                onChange={handlePasswordChange}
                required
                minLength={10}
                disabled={saving}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all disabled:bg-gray-50 disabled:cursor-not-allowed"
              />
            </div>

            <div className="flex gap-3 pt-4">
              <button
                type="submit"
                disabled={saving}
                className="px-6 py-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {saving ? 'Changing...' : 'Change Password'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowPasswordForm(false)
                  setPasswordData({
                    currentPassword: '',
                    newPassword: '',
                    confirmPassword: '',
                  })
                  setError('')
                }}
                disabled={saving}
                className="px-6 py-2 bg-gray-200 hover:bg-gray-300 text-gray-700 font-semibold rounded-lg transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Two-Step Verification - available to every user EXCEPT demo accounts (shared login,
          codes go to a dead inbox, so enabling it would lock everyone out of the demo). */}
      {user?.isDemoOrg ? (
        <div className="bg-white rounded-xl shadow-md border border-gray-200 p-6 mb-6">
          <div className="flex items-start gap-2 pr-4">
            <Lock className="h-5 w-5 text-gray-400 mt-0.5" />
            <div>
              <h2 className="text-xl font-semibold text-gray-900">Two-Step Verification</h2>
              <p className="text-sm text-gray-500 mt-1">
                Turned off for demo accounts. Demo logins are shared, so a sign-in code cannot be delivered.
              </p>
            </div>
          </div>
        </div>
      ) : (
        <div className="bg-white rounded-xl shadow-md border border-gray-200 p-6 mb-6">
          <div className="flex items-center justify-between">
            <div className="flex items-start gap-2 pr-4">
              <Lock className="h-5 w-5 text-blue-600 mt-0.5" />
              <div>
                <h2 className="text-xl font-semibold text-gray-900">Two-Step Verification</h2>
                <p className="text-sm text-gray-500 mt-1">
                  When on, signing in requires a 6-digit code emailed to you - extra protection if your
                  password is ever leaked.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => toggleTwoFA(!twoFAEnabled)}
              disabled={twoFASaving}
              role="switch"
              aria-checked={twoFAEnabled}
              className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                twoFAEnabled ? 'bg-blue-600' : 'bg-gray-300'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                  twoFAEnabled ? 'translate-x-5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>
          <p className="mt-3 text-sm font-medium">
            Status:{' '}
            <span className={twoFAEnabled ? 'text-green-600' : 'text-gray-500'}>
              {twoFAEnabled ? 'Enabled' : 'Disabled'}
            </span>
          </p>
        </div>
      )}

      {/* Language - available to every user */}
      <div className="bg-white rounded-xl shadow-md border border-gray-200 p-6 mb-6">
        <div className="flex items-center gap-2 mb-4">
          <Globe className="h-5 w-5 text-blue-600" />
          <h2 className="text-xl font-semibold text-gray-900">Language</h2>
        </div>
        <p className="text-sm text-gray-500 mb-3">Choose the display language for the app.</p>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={() => setLanguage('en')}
            className={`px-4 py-2 rounded-lg border font-medium ${language === 'en' ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}
          >
            English
          </button>
          <button
            type="button"
            onClick={() => setLanguage('ur')}
            className={`px-4 py-2 rounded-lg border font-medium ${language === 'ur' ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}
          >
            اردو
          </button>
        </div>
      </div>

      </>
      )}

      {/* ===== STORE (shop) section - Only for STORE_MANAGER ===== */}
      {settingsTab === 'store' && isStoreManager && (
        <>
          {/* Receipt Header Settings */}
          <div className="bg-white rounded-xl shadow-md border border-gray-200 p-6 mb-6">
            <div className="flex items-center gap-2 mb-4">
              <SettingsIcon className="h-5 w-5 text-blue-600" />
              <h2 className="text-xl font-semibold text-gray-900">Receipt Header Settings</h2>
            </div>

            {loadingSettings ? (
              <div className="text-gray-600">Loading settings...</div>
            ) : (
              <div className="space-y-6">
                {/* Logo Upload */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Store Logo (PNG format, max 2MB)
                  </label>
                  <div className="flex items-start gap-4">
                    {logoPreview && (
                      <div className="relative">
                        <Image
                          src={logoPreview}
                          alt="Store logo preview"
                          width={128}
                          height={128}
                          className="w-32 h-32 object-contain border border-gray-300 rounded-lg bg-gray-50"
                        />
                        {shopSettings.logoUrl && (
                          <button
                            type="button"
                            onClick={handleLogoRemove}
                            disabled={uploadingLogo}
                            className="absolute -top-2 -right-2 bg-red-500 text-white rounded-full w-6 h-6 flex items-center justify-center text-xs hover:bg-red-600 disabled:opacity-50"
                            title="Remove logo"
                          >
                            ×
                          </button>
                        )}
                      </div>
                    )}
                    <div className="flex-1">
                      <input
                        type="file"
                        accept="image/png"
                        onChange={handleLogoChange}
                        disabled={uploadingLogo || savingSettings}
                        className="block w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-semibold file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100 disabled:opacity-50 disabled:cursor-not-allowed"
                      />
                      {logoFile && !shopSettings.logoUrl && (
                        <button
                          type="button"
                          onClick={handleLogoUpload}
                          disabled={uploadingLogo}
                          className="mt-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {uploadingLogo ? 'Uploading...' : 'Upload Logo'}
                        </button>
                      )}
                      <p className="mt-1 text-xs text-gray-500">
                        Upload a PNG image to display on receipts. Recommended size: 200x200px or smaller.
                      </p>
                    </div>
                  </div>
                </div>

                {/* Receipt Header Display Option */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Receipt Header Display
                  </label>
                  <select
                    value={shopSettings.receiptHeaderDisplay}
                    onChange={(e) => setShopSettings({ ...shopSettings, receiptHeaderDisplay: e.target.value as any })}
                    disabled={savingSettings}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all disabled:bg-gray-50 disabled:cursor-not-allowed"
                  >
                    <option value="NAME_ONLY">Show Store Name Only</option>
                    <option value="LOGO_ONLY">Show Logo Only</option>
                    <option value="BOTH">Show Both Name and Logo</option>
                  </select>
                  <p className="mt-1 text-xs text-gray-500">
                    Choose what to display at the top of receipts.
                  </p>
                </div>

                {/* Timezone */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Shop Timezone
                  </label>
                  <select
                    value={shopSettings.timezone}
                    onChange={(e) => setShopSettings({ ...shopSettings, timezone: e.target.value })}
                    disabled={savingSettings}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all disabled:bg-gray-50 disabled:cursor-not-allowed"
                  >
                    {COMMON_TIMEZONES.map((tz) => (
                      <option key={tz.value} value={tz.value}>
                        {tz.label}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-xs text-gray-500">
                    Used to decide what counts as &quot;today&quot; on dashboards and reports.
                  </p>
                </div>

                {/* Card Payment Fee Settings */}
                <div className="mt-4 space-y-3">
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Card Payment Fee (%)
                  </label>
                  <div className="flex items-center gap-3">
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step={0.01}
                      value={shopSettings.cardFeePercent}
                      onChange={(e) =>
                        setShopSettings({
                          ...shopSettings,
                          cardFeePercent: Number(e.target.value) || 0,
                        })
                      }
                      disabled={savingSettings}
                      className="w-32 px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all disabled:bg-gray-50 disabled:cursor-not-allowed text-right"
                    />
                    <span className="text-sm text-gray-600">
                      Applied on total after discount when payment method is CARD. 0 = no fee.
                    </span>
                  </div>

                  <div className="flex items-center">
                    <input
                      type="checkbox"
                      id="allowCardFeeOverride"
                      checked={shopSettings.allowCardFeeOverride}
                      onChange={(e) =>
                        setShopSettings({
                          ...shopSettings,
                          allowCardFeeOverride: e.target.checked,
                        })
                      }
                      disabled={savingSettings}
                      className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500 disabled:cursor-not-allowed"
                    />
                    <label htmlFor="allowCardFeeOverride" className="ml-2 text-sm text-gray-700">
                      Allow cashier to change card fee % per sale
                    </label>
                  </div>
                </div>

                <div className="pt-4 border-t border-gray-200">
                  <button
                    type="button"
                    onClick={handleShopSettingsSubmit}
                    disabled={savingSettings}
                    className="px-6 py-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {savingSettings ? 'Saving...' : 'Save Receipt Settings'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Product units (always available; manages the unit dropdown used by products) */}
          {isStoreManager && (
            <div className="bg-white rounded-xl shadow-md border border-gray-200 p-6 mb-6">
              <div className="flex items-center gap-2 mb-4">
                <SlidersHorizontal className="h-5 w-5 text-blue-600" />
                <h2 className="text-xl font-semibold text-gray-900">Product units</h2>
              </div>
              {loadingSettings ? (
                <div className="text-gray-600">Loading units...</div>
              ) : (
                <div className="space-y-4">
                  <p className="text-sm text-gray-500">
                    These units appear in the Add and Edit Product dropdown. Add the ones your shop uses and remove any you do not need.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {shopSettings.units.length === 0 && (
                      <span className="text-sm text-gray-400">No units yet. Add one below.</span>
                    )}
                    {shopSettings.units.map((u) => (
                      <span
                        key={u}
                        className="inline-flex items-center gap-1 rounded-full bg-blue-50 text-blue-700 text-sm px-3 py-1 border border-blue-200"
                      >
                        {u}
                        <button
                          type="button"
                          onClick={() => removeUnit(u)}
                          disabled={savingSettings}
                          aria-label={`Remove ${u}`}
                          className="text-blue-400 hover:text-red-600 disabled:cursor-not-allowed text-base leading-none"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={newUnit}
                      onChange={(e) => setNewUnit(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          addUnit()
                        }
                      }}
                      placeholder="e.g. tablet, plate, gram"
                      maxLength={24}
                      disabled={savingSettings}
                      className="w-52 px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all disabled:bg-gray-50"
                    />
                    <button
                      type="button"
                      onClick={addUnit}
                      disabled={savingSettings || !newUnit.trim()}
                      className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-800 font-medium rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Add unit
                    </button>
                  </div>
                  <div className="pt-4 border-t border-gray-200">
                    <button
                      type="button"
                      onClick={handleShopSettingsSubmit}
                      disabled={savingSettings}
                      className="px-6 py-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {savingSettings ? 'Saving...' : 'Save units'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Business Features (shown only when the shop's business type has them) */}
          {isStoreManager && hasAnyFeature && (
            <div className="bg-white rounded-xl shadow-md border border-gray-200 p-6 mb-6">
              <div className="flex items-center gap-2 mb-4">
                <SlidersHorizontal className="h-5 w-5 text-blue-600" />
                <h2 className="text-xl font-semibold text-gray-900">Business Features</h2>
              </div>
              {loadingSettings ? (
                <div className="text-gray-600">Loading features...</div>
              ) : (
                <div className="space-y-5">
                  {/* Quotations */}
                  {showQuotations && (
                    <div className="flex items-start">
                      <input
                        type="checkbox"
                        id="enableQuotations"
                        checked={shopSettings.enableQuotations}
                        onChange={(e) => setShopSettings({ ...shopSettings, enableQuotations: e.target.checked })}
                        disabled={savingSettings}
                        className="mt-0.5 w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                      />
                      <label htmlFor="enableQuotations" className="ml-2 text-sm text-gray-700">
                        <span className="font-medium">Quotations</span>
                        <span className="block text-xs text-gray-500">Give a customer a written price estimate, then turn it into a sale in one click.</span>
                      </label>
                    </div>
                  )}

                  {/* Trade pricing (Retail/Trade toggle at POS) */}
                  {showTradePricing && (
                    <div className="flex items-start">
                      <input
                        type="checkbox"
                        id="enableTradePricing"
                        checked={shopSettings.enableTradePricing}
                        onChange={(e) => setShopSettings({ ...shopSettings, enableTradePricing: e.target.checked })}
                        disabled={savingSettings}
                        className="mt-0.5 w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                      />
                      <label htmlFor="enableTradePricing" className="ml-2 text-sm text-gray-700">
                        <span className="font-medium">Trade pricing</span>
                        <span className="block text-xs text-gray-500">Show a Retail / Trade price toggle at checkout for dealers and bulk buyers.</span>
                      </label>
                    </div>
                  )}

                  {/* Unit splitting (pharmacy) */}
                  {showUnitSplitting && (
                    <div className="flex items-start">
                      <input
                        type="checkbox"
                        id="enableUnitSplitting"
                        checked={shopSettings.enableUnitSplitting}
                        onChange={(e) => setShopSettings({ ...shopSettings, enableUnitSplitting: e.target.checked })}
                        disabled={savingSettings}
                        className="mt-0.5 w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                      />
                      <label htmlFor="enableUnitSplitting" className="ml-2 text-sm text-gray-700">
                        <span className="font-medium">Multi-level packaging</span>
                        <span className="block text-xs text-gray-500">Sell the same product by carton, box or loose unit, each with its own price.</span>
                      </label>
                    </div>
                  )}

                  {/* Batch & expiry tracking (pharmacy / perishables) */}
                  {showBatchExpiry && (
                    <div className="flex items-start">
                      <input
                        type="checkbox"
                        id="batchExpiry"
                        checked={shopSettings.batchExpiry}
                        onChange={(e) => setShopSettings({ ...shopSettings, batchExpiry: e.target.checked })}
                        disabled={savingSettings}
                        className="mt-0.5 w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                      />
                      <label htmlFor="batchExpiry" className="ml-2 text-sm text-gray-700">
                        <span className="font-medium">Batch &amp; expiry tracking</span>
                        <span className="block text-xs text-gray-500">Record batch number + expiry at stock-in, sell earliest-expiry first, alert before expiry.</span>
                      </label>
                    </div>
                  )}

                  {/* Restaurant: service + delivery charges */}
                  {showRestaurantCharges && (
                    <div className="space-y-4 rounded-lg border border-gray-200 p-4">
                      <p className="text-sm font-semibold text-gray-900">Restaurant charges</p>

                      {/* Service charge */}
                      <div className="flex items-start">
                        <input
                          type="checkbox"
                          id="enableServiceCharge"
                          checked={shopSettings.enableServiceCharge}
                          onChange={(e) => setShopSettings({ ...shopSettings, enableServiceCharge: e.target.checked })}
                          disabled={savingSettings}
                          className="mt-0.5 w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                        />
                        <label htmlFor="enableServiceCharge" className="ml-2 text-sm text-gray-700">
                          <span className="font-medium">Service charge</span>
                          <span className="block text-xs text-gray-500">Added to dine-in bills.</span>
                        </label>
                      </div>
                      {shopSettings.enableServiceCharge && (
                        <div className="ml-6 space-y-3">
                          <div className="flex items-center gap-3">
                            <input
                              type="number"
                              min={0}
                              max={100}
                              step={0.01}
                              value={shopSettings.serviceChargePercent}
                              onChange={(e) => setShopSettings({ ...shopSettings, serviceChargePercent: Number(e.target.value) || 0 })}
                              disabled={savingSettings}
                              className="w-28 px-3 py-2 border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 text-right"
                            />
                            <span className="text-sm text-gray-600">% of bill</span>
                          </div>
                          <div className="flex items-center">
                            <input
                              type="checkbox"
                              id="allowServiceChargeOverride"
                              checked={shopSettings.allowServiceChargeOverride}
                              onChange={(e) => setShopSettings({ ...shopSettings, allowServiceChargeOverride: e.target.checked })}
                              disabled={savingSettings}
                              className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                            />
                            <label htmlFor="allowServiceChargeOverride" className="ml-2 text-sm text-gray-700">
                              Allow cashier to change service charge per bill
                            </label>
                          </div>
                        </div>
                      )}

                      {/* Delivery charge */}
                      <div className="flex items-start">
                        <input
                          type="checkbox"
                          id="enableDeliveryCharge"
                          checked={shopSettings.enableDeliveryCharge}
                          onChange={(e) => setShopSettings({ ...shopSettings, enableDeliveryCharge: e.target.checked })}
                          disabled={savingSettings}
                          className="mt-0.5 w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                        />
                        <label htmlFor="enableDeliveryCharge" className="ml-2 text-sm text-gray-700">
                          <span className="font-medium">Delivery charge</span>
                          <span className="block text-xs text-gray-500">Added to delivery orders.</span>
                        </label>
                      </div>
                      {shopSettings.enableDeliveryCharge && (
                        <div className="ml-6 space-y-3">
                          <div className="flex items-center gap-2">
                            {(['FIXED', 'PERCENT'] as const).map((mode) => (
                              <button
                                key={mode}
                                type="button"
                                onClick={() => setShopSettings({ ...shopSettings, deliveryChargeMode: mode })}
                                disabled={savingSettings}
                                className={`px-3 py-1.5 text-sm rounded-lg border transition-colors ${
                                  shopSettings.deliveryChargeMode === mode
                                    ? 'bg-blue-600 text-white border-blue-600'
                                    : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
                                }`}
                              >
                                {mode === 'FIXED' ? 'Fixed amount' : 'Percentage'}
                              </button>
                            ))}
                          </div>
                          {shopSettings.deliveryChargeMode === 'FIXED' ? (
                            <div className="flex items-center gap-3">
                              <input
                                type="number"
                                min={0}
                                step={1}
                                value={shopSettings.deliveryChargeDefault}
                                onChange={(e) => setShopSettings({ ...shopSettings, deliveryChargeDefault: Number(e.target.value) || 0 })}
                                disabled={savingSettings}
                                className="w-32 px-3 py-2 border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 text-right"
                              />
                              <span className="text-sm text-gray-600">Rs default (editable per order)</span>
                            </div>
                          ) : (
                            <div className="flex items-center gap-3">
                              <input
                                type="number"
                                min={0}
                                max={100}
                                step={0.01}
                                value={shopSettings.deliveryChargePercent}
                                onChange={(e) => setShopSettings({ ...shopSettings, deliveryChargePercent: Number(e.target.value) || 0 })}
                                disabled={savingSettings}
                                className="w-28 px-3 py-2 border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 text-right"
                              />
                              <span className="text-sm text-gray-600">% of bill</span>
                            </div>
                          )}
                        </div>
                      )}

                      {/* SC vs delivery rule */}
                      {shopSettings.enableServiceCharge && shopSettings.enableDeliveryCharge && (
                        <div className="flex items-center">
                          <input
                            type="checkbox"
                            id="removeServiceChargeOnDelivery"
                            checked={shopSettings.removeServiceChargeOnDelivery}
                            onChange={(e) => setShopSettings({ ...shopSettings, removeServiceChargeOnDelivery: e.target.checked })}
                            disabled={savingSettings}
                            className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                          />
                          <label htmlFor="removeServiceChargeOnDelivery" className="ml-2 text-sm text-gray-700">
                            Drop the service charge on delivery orders
                          </label>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="pt-4 border-t border-gray-200">
                    <button
                      type="button"
                      onClick={handleShopSettingsSubmit}
                      disabled={savingSettings}
                      className="px-6 py-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {savingSettings ? 'Saving...' : 'Save Features'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Sales & Cash Drawer */}
          <div className="bg-white rounded-xl shadow-md border border-gray-200 p-6 mb-6">
            <div className="flex items-center gap-2 mb-4">
              <CreditCard className="h-5 w-5 text-blue-600" />
              <h2 className="text-xl font-semibold text-gray-900">Sales &amp; Cash Drawer</h2>
            </div>
            {loadingSettings ? (
              <div className="text-gray-600">Loading settings...</div>
            ) : (
              <form onSubmit={handleShopSettingsSubmit} className="space-y-4">
                <div className="flex items-start">
                  <input
                    type="checkbox"
                    id="requireOpenDrawer"
                    checked={shopSettings.requireOpenDrawer}
                    onChange={(e) => setShopSettings({ ...shopSettings, requireOpenDrawer: e.target.checked })}
                    disabled={savingSettings}
                    className="mt-0.5 w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500 disabled:cursor-not-allowed"
                  />
                  <label htmlFor="requireOpenDrawer" className="ml-2 text-sm text-gray-700">
                    Require an open cash drawer before selling
                    <span className="block text-xs text-gray-500">
                      Cashiers must open their drawer (with a starting float) before they can make a sale. Leave off to keep selling free and track drawers only when opened.
                    </span>
                  </label>
                </div>
                <div className="pt-2">
                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="px-6 py-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {savingSettings ? 'Saving...' : 'Save'}
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* Printer Settings */}
          <div className="bg-white rounded-xl shadow-md border border-gray-200 p-6 mb-6">
            <div className="flex items-center gap-2 mb-4">
              <Printer className="h-5 w-5 text-blue-600" />
              <h2 className="text-xl font-semibold text-gray-900">Printer Settings</h2>
            </div>

            {loadingSettings ? (
              <div className="text-gray-600">Loading printer settings...</div>
            ) : (
              <form onSubmit={handleShopSettingsSubmit} className="space-y-4">
                <div className="flex items-center">
                  <input
                    type="checkbox"
                    id="autoPrint"
                    checked={shopSettings.autoPrint}
                    onChange={(e) => setShopSettings({ ...shopSettings, autoPrint: e.target.checked })}
                    disabled={savingSettings}
                    className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500 disabled:cursor-not-allowed"
                  />
                  <label htmlFor="autoPrint" className="ml-2 text-sm text-gray-700">
                    Auto-print receipts after sale completion
                  </label>
                </div>

                {shopSettings.autoPrint && (
                  <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900">
                    <p className="font-semibold mb-1">Print with no popup (set up once)</p>
                    <p className="mb-2 text-blue-800">
                      Set your thermal printer as the Windows default, then open CartPOS from a desktop shortcut whose target
                      is one of the lines below. The desktop app does this automatically.
                    </p>
                    <p className="font-medium">Chrome:</p>
                    <code className="mb-2 block break-all rounded bg-blue-100 px-2 py-1">
                      {'"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --user-data-dir="C:\\CartPOS-Chrome" --kiosk-printing --app=https://cartpos.vercel.app'}
                    </code>
                    <p className="font-medium">Microsoft Edge:</p>
                    <code className="mb-2 block break-all rounded bg-blue-100 px-2 py-1">
                      {'"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --user-data-dir="C:\\CartPOS-Edge" --kiosk-printing --app=https://cartpos.vercel.app'}
                    </code>
                    <p className="font-semibold mb-1">Still seeing the print popup?</p>
                    <ul className="list-disc space-y-0.5 pl-4 text-blue-800">
                      <li>Close every browser window, then open CartPOS only from this shortcut.</li>
                      <li>Keep the --user-data-dir part. It makes the shortcut start its own browser, so an already open window cannot drop the no-popup setting.</li>
                      <li>The first time, log in to CartPOS again inside this shortcut.</li>
                      <li>In Windows Printers settings, turn off &quot;Let Windows manage my default printer&quot; so your thermal printer stays the default.</li>
                    </ul>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-sm font-medium text-gray-700">Invoice paper</label>
                    <select
                      value={shopSettings.invoicePaper}
                      onChange={(e) => setShopSettings({ ...shopSettings, invoicePaper: e.target.value as 'THERMAL_80MM' | 'A4' })}
                      disabled={savingSettings}
                      className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none disabled:bg-gray-50"
                    >
                      <option value="THERMAL_80MM">Thermal 80mm</option>
                      <option value="A4">A4</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-medium text-gray-700">Quotation paper</label>
                    <select
                      value={shopSettings.quotationPaper}
                      onChange={(e) => setShopSettings({ ...shopSettings, quotationPaper: e.target.value as 'THERMAL_80MM' | 'A4' })}
                      disabled={savingSettings}
                      className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none disabled:bg-gray-50"
                    >
                      <option value="THERMAL_80MM">Thermal 80mm</option>
                      <option value="A4">A4</option>
                    </select>
                  </div>
                </div>
                <p className="text-xs text-gray-500">
                  Silent (kiosk) printing uses your computer&apos;s default printer. If you use two printers, set the one for invoices as default and print the other document from a normal browser window to choose the printer.
                </p>

                <div className="pt-4">
                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="px-6 py-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {savingSettings ? 'Saving...' : 'Save Printer Settings'}
                  </button>
                </div>
              </form>
            )}
            {!loadingSettings && <NoteTemplatesManager />}
          </div>
        </>
      )}
    </div>
  )
}
