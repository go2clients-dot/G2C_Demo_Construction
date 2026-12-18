import { useEffect, useState, type FormEvent, type ChangeEvent } from "react";
import {
  Building2,
  CheckCircle2,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { useAuth } from "../auth";
import { notifyBrandingUpdated, useBranding } from "../branding";
import { Button, Card, ErrorNotice, Input } from "./ui";
import { api, API_URL } from "../lib/api";
import { prepareImageForUpload, validateImageFile, IMAGE_PRESETS } from "../lib/imageOptimization";

export function CompanyBrandingSection({ title = "Company Branding" }: { title?: string } = {}) {
  const { user } = useAuth();
  const { branding, updateBrandingState } = useBranding();

  const [companyName, setCompanyName] = useState(branding.companyName || "G2C Construction");
  const [companySubtitle, setCompanySubtitle] = useState(branding.companySubtitle || "CONSTRUCTION MANAGEMENT ERP");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [removeLogo, setRemoveLogo] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");

  useEffect(() => {
    setCompanyName(branding.companyName || "G2C Construction");
    setCompanySubtitle(branding.companySubtitle || "CONSTRUCTION MANAGEMENT ERP");
    if (!selectedFile) {
      setPreviewUrl(branding.hasCustomLogo ? branding.logoUrl : null);
      setRemoveLogo(false);
    }
  }, [branding, selectedFile]);

  useEffect(() => {
    return () => {
      if (previewUrl && previewUrl.startsWith("blob:")) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const isAdmin =
    user?.role === "SUPER_ADMIN" ||
    user?.role === "ADMIN" ||
    Boolean(user?.permissions?.includes("settings.manage"));

  if (!isAdmin) return null;

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    setError("");
    setSuccessMessage("");
    const file = e.target.files?.[0];
    if (!file) return;

    const validation = validateImageFile(file);
    if (!validation.valid) {
      setError(validation.error || "Please select a supported image file.");
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setError("Image file size must be less than 5 MB.");
      return;
    }

    setSelectedFile(file);
    setRemoveLogo(false);
    const objectUrl = URL.createObjectURL(file);
    setPreviewUrl(objectUrl);
  };

  const handleRemoveLogo = () => {
    setSelectedFile(null);
    setRemoveLogo(true);
    setPreviewUrl(null);
    setError("");
    setSuccessMessage("");
  };

  const handleResetToDefaults = () => {
    setCompanyName("G2C Construction");
    setCompanySubtitle("CONSTRUCTION MANAGEMENT ERP");
    setSelectedFile(null);
    setRemoveLogo(true);
    setPreviewUrl(null);
    setError("");
    setSuccessMessage("");
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setSuccessMessage("");
    setSaving(true);

    try {
      const formData = new FormData();
      formData.append("companyName", companyName.trim() || "G2C Construction");
      formData.append("companySubtitle", companySubtitle.trim());
      if (selectedFile) {
        formData.append("logo", await prepareImageForUpload(selectedFile, IMAGE_PRESETS.COMPANY_LOGO));
      }
      if (removeLogo) {
        formData.append("removeLogo", "true");
      }

      const res = await api<{
        success: boolean;
        message: string;
        branding: {
          companyName: string;
          companySubtitle: string;
          logoUrl: string | null;
          hasCustomLogo: boolean;
        };
      }>("/admin/branding", {
        method: "POST",
        body: formData,
      });

      setSelectedFile(null);
      setRemoveLogo(false);
      setSuccessMessage(res.message || "Company branding updated successfully.");

      const fullLogoUrl = res.branding.logoUrl
        ? (res.branding.logoUrl.startsWith("http") ? res.branding.logoUrl : `${API_URL}${res.branding.logoUrl}`)
        : null;

      updateBrandingState({
        companyName: res.branding.companyName,
        companySubtitle: res.branding.companySubtitle,
        logoUrl: fullLogoUrl,
        hasCustomLogo: res.branding.hasCustomLogo,
      });

      notifyBrandingUpdated();
    } catch (err: any) {
      setError(err?.message || "Failed to update company branding.");
    } finally {
      setSaving(false);
    }
  };

  const isShowingCustomLogo = Boolean((previewUrl || (branding.hasCustomLogo && branding.logoUrl)) && !removeLogo);

  return (
    <Card className="p-6 bg-white shadow-sm space-y-6" id="company-branding">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-stone-100 pb-4">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#345CF4]/10 text-[#345CF4] shrink-0">
            <Building2 className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-base font-bold text-stone-900">{title}</h2>
            <p className="text-xs text-stone-500">
              Configure company name, subtitle, and logo displayed in the ERP sidebar.
            </p>
          </div>
        </div>
        <span className="self-start sm:self-auto inline-flex items-center gap-1 rounded bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800 ring-1 ring-inset ring-amber-200">
          <ShieldCheck size={12} /> Admin Controlled
        </span>
      </div>

      {error && <ErrorNotice message={error} />}
      {successMessage && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-center gap-2">
          <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
          <span>{successMessage}</span>
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-2">
            <label
              htmlFor="branding-company-name"
              className="text-xs font-semibold uppercase tracking-wider text-stone-700 block"
            >
              Company Name
            </label>
            <Input
              id="branding-company-name"
              type="text"
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
              placeholder="e.g. G2C Construction"
              required
              maxLength={50}
            />
            <p className="text-[11px] text-stone-400">Default: G2C Construction. Displayed at the top of the sidebar.</p>
          </div>

          <div className="space-y-2">
            <label
              htmlFor="branding-company-subtitle"
              className="text-xs font-semibold uppercase tracking-wider text-stone-700 block"
            >
              Company Subtitle
            </label>
            <Input
              id="branding-company-subtitle"
              type="text"
              value={companySubtitle}
              onChange={(e) => setCompanySubtitle(e.target.value)}
              placeholder="e.g. CONSTRUCTIONS ERP"
              maxLength={50}
            />
            <p className="text-[11px] text-stone-400">Default: CONSTRUCTIONS ERP. Displayed below the company name.</p>
          </div>
        </div>

        {/* Logo Configuration & Preview */}
        <div className="space-y-3 pt-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-stone-700 block">
            Company Logo & Preview
          </span>
          <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5 p-4 rounded-xl border border-stone-200 bg-stone-50/50">
            {/* Logo Preview */}
            <div className="flex flex-col items-center gap-1.5 shrink-0">
              <div className="grid h-16 w-16 place-items-center rounded-2xl bg-gradient-to-br from-[#1E335A] to-[#0A1220] border-2 border-[#D6A85B]/50 text-[#D6A85B] shadow-md overflow-hidden">
                {isShowingCustomLogo ? (
                  <img
                    src={previewUrl || branding.logoUrl || ""}
                    alt="Logo preview"
                    className="h-full w-full object-contain p-1.5"
                  />
                ) : (
                  <Building2 size={28} />
                )}
              </div>
              <span className="text-[10px] font-medium text-stone-500 uppercase tracking-wider">
                {isShowingCustomLogo ? "Custom Logo" : "Default Icon"}
              </span>
            </div>

            {/* Controls */}
            <div className="flex-1 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <label className="cursor-pointer">
                  <input
                    type="file"
                    accept="image/*,.heic,.heif,.bmp,.tif,.tiff"
                    onChange={handleFileChange}
                    className="sr-only"
                  />
                  <span className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 shadow-sm hover:bg-stone-50 transition-colors">
                    <Upload size={14} />
                    {isShowingCustomLogo ? "Replace Logo" : "Upload Logo"}
                  </span>
                </label>

                {isShowingCustomLogo && (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={handleRemoveLogo}
                    className="h-9 px-3 text-xs text-rose-600 border-rose-200 hover:bg-rose-50"
                  >
                    <Trash2 size={13} className="mr-1" />
                    Remove Logo
                  </Button>
                )}

                <Button
                  type="button"
                  variant="ghost"
                  onClick={handleResetToDefaults}
                  className="h-9 px-3 text-xs text-stone-600 hover:text-stone-900"
                  title="Reset to default company name, subtitle, and icon"
                >
                  <RotateCcw size={13} className="mr-1" />
                  Reset to Defaults
                </Button>
              </div>

              <p className="text-[11px] text-stone-500">
                Supports PNG, JPG, and WebP (max 5 MB). Displayed in the sidebar header and across the ERP workspace.
              </p>
              {selectedFile && (
                <p className="text-xs text-blue-600 font-medium">
                  Selected file: {selectedFile.name} ({(selectedFile.size / 1024).toFixed(1)} KB) — click Save Changes to apply.
                </p>
              )}
              {removeLogo && (
                <p className="text-xs text-amber-700 font-medium">
                  Logo will be removed and reverted to the default icon upon saving.
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center justify-end gap-3 pt-3 border-t border-stone-100">
          <Button
            type="submit"
            disabled={saving}
            className="gap-2 bg-[#345CF4] hover:bg-[#2848c4] text-white"
          >
            <Save size={15} />
            {saving ? "Saving Changes..." : "Save Changes"}
          </Button>
        </div>
      </form>
    </Card>
  );
}
