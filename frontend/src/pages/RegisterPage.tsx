import { FormEvent, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  HeartHandshake,
  LockKeyhole,
  Mail,
  X,
  User,
  Users,
} from "lucide-react";
import { Link, useNavigate } from "react-router-dom";

import logo from "../assets/logo-stuntrack.png";
import { apiUrl } from "../lib/api";

type Role = "orang_tua" | "volunteer";

const roleOptions: Array<{
  value: Role;
  label: string;
  description: string;
  icon: typeof Users;
}> = [
  { value: "orang_tua", label: "Orang Tua", description: "Pantau pertumbuhan dan kesehatan si kecil.", icon: Users },
  { value: "volunteer", label: "Volunteer", description: "Bantu keluarga dengan pengetahuan dan pendampingan.", icon: HeartHandshake },
];

function RegisterPage() {
  const navigate = useNavigate();
  const [role, setRole] = useState<Role>("orang_tua");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [toast, setToast] = useState({ visible: false, leaving: false, type: "success" as "success" | "error", message: "" });
  const toastTimers = useRef<number[]>([]);

  function clearToastTimers() {
    toastTimers.current.forEach((timer) => window.clearTimeout(timer));
    toastTimers.current = [];
  }

  function showToast(type: "success" | "error", message: string) {
    clearToastTimers();
    setToast({ visible: true, leaving: false, type, message });
    toastTimers.current = [
      window.setTimeout(() => setToast((current) => ({ ...current, leaving: true })), 4200),
      window.setTimeout(() => setToast({ visible: false, leaving: false, type: "success", message: "" }), 4700),
    ];
  }

  function dismissToast() {
    clearToastTimers();
    setToast((current) => ({ ...current, leaving: true }));
    toastTimers.current = [window.setTimeout(() => setToast({ visible: false, leaving: false, type: "success", message: "" }), 500)];
  }

  useEffect(() => () => clearToastTimers(), []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSubmitting(true);
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const payload = {
      name: String(form.get("name") ?? "").trim(),
      email: String(form.get("email") ?? "").trim(),
      password: String(form.get("password") ?? ""),
      role,
    };

    try {
      const response = await fetch(apiUrl("/api/auth/register"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = (await response.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!response.ok) throw new Error(result.message || result.error || "Pendaftaran belum berhasil. Coba lagi.");
      showToast("success", result.message || "Akun berhasil dibuat. Selamat datang di StunTrack!");
      formElement.reset();
      setRole("orang_tua");
    } catch (submitError) {
      showToast(
        "error",
        submitError instanceof TypeError
          ? "Tidak dapat terhubung ke server. Pastikan backend StunTrack sedang berjalan di port 3000."
          : submitError instanceof Error
            ? submitError.message
            : "Pendaftaran belum berhasil. Coba lagi.",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <main className="min-h-screen bg-[#f3efea] bg-[linear-gradient(135deg,rgba(28,95,189,0.13),transparent_38%),linear-gradient(315deg,rgba(22,134,121,0.12),transparent_35%)] px-3 py-3 text-[#24313a] sm:px-5 sm:py-7">
      <section className="mx-auto flex min-h-[calc(100vh-1.5rem)] w-full max-w-[1138px] flex-col overflow-hidden rounded-lg border border-[#d7d0c9] bg-[#fffdf9] shadow-[0_18px_60px_rgba(70,53,39,0.13)] sm:min-h-[calc(100vh-3.5rem)]">
        <nav className="flex items-center justify-between gap-4 border-b border-[#e7dfd7] bg-white/75 px-5 py-4 md:px-7" aria-label="Site">
          <Link className="inline-flex items-center gap-3 text-[#1c5fbd]" to="/" aria-label="StunTrack home">
            <img className="h-[50px] w-[50px] shrink-0 object-contain" src={logo} alt="" />
            <span className="grid gap-0.5 leading-none"><strong className="text-[1.28rem] font-black text-[#1d61bc]">StunTrack</strong><small className="text-xs font-extrabold uppercase text-[#657b86]">Baby growth monitor</small></span>
          </Link>
          <Link className="inline-flex items-center gap-2 font-extrabold text-[#4f6267] transition hover:text-[#1d61bc]" to="/"><ArrowLeft size={18} />Back to home</Link>
        </nav>

        <div className="grid flex-1 lg:grid-cols-[minmax(280px,0.82fr)_minmax(430px,1fr)]">
          <aside className="relative hidden overflow-hidden bg-[#1c5fbd] px-10 py-12 text-white lg:flex lg:flex-col lg:justify-between">
            <div className="absolute -right-24 -top-20 h-72 w-72 rounded-full border-[34px] border-white/10" />
            <div className="absolute -bottom-28 -left-20 h-64 w-64 rounded-full bg-[#168679]/40" />
            <div className="relative"><p className="mb-5 text-sm font-black uppercase tracking-[0.18em] text-blue-100">Join the community</p><h1 className="max-w-sm text-4xl font-black leading-tight">Mulai langkah kecil untuk tumbuh lebih sehat.</h1><p className="mt-5 max-w-sm leading-relaxed text-blue-100">Buat akun StunTrack dan dapatkan ruang yang lebih terarah untuk memantau pertumbuhan anak serta berbagi dukungan.</p></div>
            <div className="relative rounded-lg border border-white/20 bg-white/10 p-5 backdrop-blur-sm"><CheckCircle2 className="mb-3" size={22} /><p className="font-extrabold">Aman dan sederhana</p><p className="mt-1 text-sm leading-relaxed text-blue-100">Hanya data penting yang dibutuhkan untuk memulai.</p></div>
          </aside>

          <section className="flex items-center justify-center px-5 py-9 sm:px-10 lg:px-14" aria-labelledby="register-title">
            <div className="w-full max-w-[510px]">
              <p className="mb-2 text-sm font-black uppercase tracking-[0.14em] text-[#1c5fbd]">Create your account</p>
              <h1 id="register-title" className="font-serif text-4xl font-bold text-[#303b45] sm:text-[2.8rem]">Register a new account</h1>
              <p className="mt-3 leading-relaxed text-[#65747b]">Isi data berikut untuk bergabung dengan StunTrack.</p>

              <form className="mt-8 grid gap-5" onSubmit={handleSubmit}>
                <label className="grid gap-2 text-sm font-extrabold text-[#405155]" htmlFor="name"><span className="inline-flex items-center gap-2"><User size={17} className="text-[#1c5fbd]" />Nama</span><input className="h-12 rounded-lg border border-[#cbd8df] bg-white px-4 font-medium text-[#24313a] outline-none transition placeholder:text-[#9aa8af] focus:border-[#1c5fbd] focus:ring-4 focus:ring-[#1c5fbd]/10" id="name" name="name" placeholder="Nama lengkap" required /></label>
                <label className="grid gap-2 text-sm font-extrabold text-[#405155]" htmlFor="email"><span className="inline-flex items-center gap-2"><Mail size={17} className="text-[#1c5fbd]" />Email</span><input className="h-12 rounded-lg border border-[#cbd8df] bg-white px-4 font-medium text-[#24313a] outline-none transition placeholder:text-[#9aa8af] focus:border-[#1c5fbd] focus:ring-4 focus:ring-[#1c5fbd]/10" id="email" name="email" type="email" placeholder="nama@email.com" required /></label>
                <label className="grid gap-2 text-sm font-extrabold text-[#405155]" htmlFor="password"><span className="inline-flex items-center gap-2"><LockKeyhole size={17} className="text-[#1c5fbd]" />Password</span><input className="h-12 rounded-lg border border-[#cbd8df] bg-white px-4 font-medium text-[#24313a] outline-none transition placeholder:text-[#9aa8af] focus:border-[#1c5fbd] focus:ring-4 focus:ring-[#1c5fbd]/10" id="password" name="password" type="password" placeholder="Minimal 8 karakter" minLength={8} required /></label>

                <fieldset className="grid gap-2"><legend className="mb-1 text-sm font-extrabold text-[#405155]">Pilih role</legend><div className="grid gap-3 sm:grid-cols-2">{roleOptions.map(({ value, label, description, icon: Icon }) => <label className={`relative cursor-pointer rounded-lg border p-4 transition ${role === value ? "border-[#1c5fbd] bg-[#eef5ff] shadow-[0_0_0_3px_rgba(28,95,189,0.1)]" : "border-[#cbd8df] bg-white hover:border-[#7fa7d9]"}`} key={value}><input className="sr-only" type="radio" name="role" value={value} checked={role === value} onChange={() => setRole(value)} /><Icon className={role === value ? "text-[#1c5fbd]" : "text-[#71838d]"} size={22} /><span className="mt-2 block font-black text-[#303b45]">{label}</span><span className="mt-1 block text-xs leading-relaxed text-[#718087]">{description}</span></label>)}</div></fieldset>
                <button className="mt-1 inline-flex h-12 items-center justify-center rounded-lg bg-[#1c5fbd] px-5 font-black text-white shadow-[0_3px_0_#124a98] transition hover:bg-[#174f9d] focus:outline-none focus:ring-4 focus:ring-[#1c5fbd]/25 disabled:cursor-wait disabled:opacity-70" type="submit" disabled={isSubmitting}>{isSubmitting ? "Creating account..." : "Create account"}</button>
              </form>
              <p className="mt-6 text-center text-sm text-[#65747b]">Sudah punya akun? <Link className="font-black text-[#1c5fbd] hover:underline" to="/login">Masuk sekarang</Link></p>
            </div>
          </section>
        </div>
      </section>
      {toast.visible && <div key={`${toast.type}-${toast.message}`} className={`fixed bottom-6 right-6 z-50 w-[min(460px,calc(100vw-2rem))] overflow-hidden rounded-xl border-2 bg-white p-5 text-[#111827] shadow-[0_12px_35px_rgba(35,63,90,0.22)] ${toast.type === "success" ? "border-[#1E60BD]" : "border-[#d9534f]"} ${toast.leaving ? "toast-exit" : "toast-enter"}`} role={toast.type === "success" ? "status" : "alert"}><div className="flex items-start gap-4"><span className={`grid h-10 w-10 shrink-0 place-items-center rounded-full text-white ${toast.type === "success" ? "bg-[#167564]" : "bg-[#d9534f]"}`}>{toast.type === "success" ? <CheckCircle2 size={22} strokeWidth={3} /> : <AlertCircle size={22} strokeWidth={3} />}</span><p className="flex-1 pt-1 text-base font-black leading-6 text-[#111827]">{toast.message}</p><button type="button" onClick={dismissToast} className="shrink-0 rounded-md p-1 text-[#71838d] transition hover:bg-[#eaf2ff] hover:text-[#1E60BD]" aria-label="Tutup notifikasi"><X size={19} /></button></div><div className="absolute inset-x-0 bottom-0 h-1 bg-[#dceaff]"><span className={`block h-full ${toast.type === "success" ? "bg-[#1E60BD]" : "bg-[#d9534f]"} toast-progress`} /></div></div>}
    </main>
  );
}

export default RegisterPage;
