import { gsap } from "gsap";
import {
  Eye,
  EyeOff,
  HardHat,
  LockKeyhole,
  Mail,
  ShieldCheck,
  UserCheck,
  UserRound,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { Navigate } from "react-router-dom";
import { useAuth } from "../auth";
import { ErrorNotice } from "../components/ui"; 

import { api, ApiClientError } from "../lib/api";
import { cn } from "../lib/utils";

type Portal = "ADMIN" | "EMPLOYEE" | "CLIENT";

const portalOptions: { id: Portal; label: string; icon: typeof ShieldCheck }[] = [
  { id: "ADMIN", label: "Admin", icon: ShieldCheck },
  { id: "EMPLOYEE", label: "Employee", icon: HardHat },
  { id: "CLIENT", label: "Client", icon: UserCheck },
];

function detectedPortal(reason: unknown): Portal | null {
  if (!(reason instanceof ApiClientError) || reason.code !== "PORTAL_MISMATCH") return null;
  const details = reason.details as { portal?: Portal } | undefined;
  if (details?.portal && portalOptions.some((option) => option.id === details.portal)) return details.portal;
  if (reason.message.includes("Client Portal access") || reason.message.includes("Client tab")) return "CLIENT";
  if (reason.message.includes("Employee access") || reason.message.includes("Employee tab")) return "EMPLOYEE";
  if (reason.message.includes("Administrator access") || reason.message.includes("Admin tab")) return "ADMIN";
  return null;
}

export function LoginPage() {
  const { user, login } = useAuth();
  const [portal, setPortal] = useState<Portal>("ADMIN");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submittingRef = useRef(false);
  const pageRef = useRef<HTMLElement>(null);
  const waveFieldRef = useRef<SVGSVGElement>(null);
  const waveGroupsRef = useRef<SVGGElement[]>([]);
  const glowRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const brandRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLDivElement>(null);
  const fieldsRef = useRef<HTMLDivElement>(null);
  const selectorIndicatorRef = useRef<HTMLDivElement>(null);
  const rolePanelRef = useRef<HTMLFormElement>(null);
  const signInButtonRef = useRef<HTMLButtonElement>(null);
  const shineRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const page = pageRef.current;
    if (!page) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let removePointerMove: (() => void) | null = null;
    const context = gsap.context(() => {
      const waves = waveGroupsRef.current.filter(Boolean);
      const card = cardRef.current;
      const brand = brandRef.current;
      const heading = headingRef.current;
      const fields = fieldsRef.current ? Array.from(fieldsRef.current.children) : [];

      if (reducedMotion) {
        gsap.set([card, brand, heading, fields], { clearProps: "all" });
        return;
      }

      gsap.set(card, { autoAlpha: 0, y: 18, scale: 0.98, filter: "blur(8px)" });
      gsap.set([brand, heading, fields], { autoAlpha: 0, y: 12 });
      gsap.timeline({ defaults: { ease: "power3.out" } })
        .to(card, { autoAlpha: 1, y: 0, scale: 1, filter: "blur(0px)", duration: 0.7 })
        .to(brand, { autoAlpha: 1, y: 0, duration: 0.42 }, "-=0.38")
        .to(heading, { autoAlpha: 1, y: 0, duration: 0.38 }, "-=0.2")
        .to(fields, { autoAlpha: 1, y: 0, duration: 0.34, stagger: 0.07 }, "-=0.16");

      waves.forEach((wave, index) => {
        gsap.to(wave, {
          x: index % 2 === 0 ? 22 : -18,
          y: index === 1 ? -10 : 8,
          rotation: index % 2 === 0 ? 1.2 : -1,
          duration: 8 + index * 1.7,
          ease: "sine.inOut",
          repeat: -1,
          yoyo: true,
        });
      });

      const moveX = gsap.quickTo(waveFieldRef.current, "x", { duration: 1.2, ease: "power3.out" });
      const moveY = gsap.quickTo(waveFieldRef.current, "y", { duration: 1.2, ease: "power3.out" });
      const glowX = gsap.quickTo(glowRef.current, "x", { duration: 0.8, ease: "power3.out" });
      const glowY = gsap.quickTo(glowRef.current, "y", { duration: 0.8, ease: "power3.out" });
      const onPointerMove = (event: PointerEvent) => {
        const bounds = page.getBoundingClientRect();
        const x = (event.clientX - bounds.left) / bounds.width - 0.5;
        const y = (event.clientY - bounds.top) / bounds.height - 0.5;
        moveX(x * 18);
        moveY(y * 12);
        glowX(x * 34);
        glowY(y * 24);
      };
      page.addEventListener("pointermove", onPointerMove, { passive: true });
      removePointerMove = () => page.removeEventListener("pointermove", onPointerMove);
    }, page);

    return () => {
      removePointerMove?.();
      context.revert();
    };
  }, []);

  useLayoutEffect(() => {
    const indicator = selectorIndicatorRef.current;
    const rolePanel = rolePanelRef.current;
    if (!indicator || !rolePanel) return;
    const index = portalOptions.findIndex((option) => option.id === portal);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      gsap.set(indicator, { xPercent: index * 100 });
      gsap.set(rolePanel, { clearProps: "all" });
      return;
    }
    gsap.to(indicator, { xPercent: index * 100, duration: 0.42, ease: "power3.out" });
    gsap.fromTo(rolePanel, { autoAlpha: 0.55, x: index === 0 ? -8 : 8 }, { autoAlpha: 1, x: 0, duration: 0.3, ease: "power2.out", overwrite: true });
  }, [portal]);

  if (user) {
    if (user.role === "CLIENT") return <Navigate to="/client/dashboard" replace />;
    return <Navigate to="/" replace />;
  }

  const choosePortal = (next: Portal) => {
    setPortal(next);
    setError("");
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submittingRef.current || busy) return;
    submittingRef.current = true;
    setBusy(true);
    setError("");
    const attemptedPortals = new Set<Portal>([portal]);
    try {
      try {
        await login(identifier, password, portal);
      } catch (reason) {
        const detected = detectedPortal(reason);
        if (!detected || attemptedPortals.has(detected)) throw reason;
        attemptedPortals.add(detected);
        setPortal(detected);
        await login(identifier, password, detected);
      }
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : "Sign in failed";
      setError(msg);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const portalTitle = portal === "ADMIN" ? "Administrator Login" : portal === "EMPLOYEE" ? "Employee Login" : "Client Login";
  const identifierLabel = portal === "ADMIN" ? "Administrator email" : portal === "EMPLOYEE" ? "Employee ID or email" : "Client ID or email";
  const identifierPlaceholder = portal === "ADMIN" ? "Enter your email" : portal === "EMPLOYEE" ? "TAV-EMP-001 or name@tavattam.com" : "client@example.com";
  const IdentifierIcon = portal === "ADMIN" ? Mail : portal === "EMPLOYEE" ? UserRound : UserCheck;

  const animateButton = (event: MouseEvent<HTMLButtonElement>, kind: "enter" | "leave" | "down" | "up") => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const button = event.currentTarget;
    if (kind === "enter") {
      gsap.to(button, { y: -1, duration: 0.22, ease: "power2.out" });
      gsap.fromTo(shineRef.current, { xPercent: -120 }, { xPercent: 120, duration: 0.7, ease: "power2.out" });
    } else if (kind === "leave") gsap.to(button, { y: 0, scale: 1, duration: 0.24, ease: "power2.out" });
    else if (kind === "down") gsap.to(button, { scale: 0.985, duration: 0.12, ease: "power2.out" });
    else gsap.to(button, { scale: 1, duration: 0.18, ease: "power2.out" });
  };

  return (
    <main ref={pageRef} className="relative isolate flex min-h-screen items-center justify-center overflow-hidden bg-[#F4F8FF] px-4 py-6 sm:px-6 sm:py-8">
      <div ref={glowRef} aria-hidden="true" className="pointer-events-none absolute left-1/2 top-1/2 h-[34rem] w-[34rem] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#7AA7FF]/15 blur-3xl" />
      <svg ref={waveFieldRef} aria-hidden="true" className="pointer-events-none absolute -inset-[8%] -z-10 h-[116%] w-[116%] opacity-80" viewBox="0 0 1440 900" preserveAspectRatio="none">
        <defs>
          <linearGradient id="login-wave-one" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stopColor="#DDEAFF" /><stop offset="1" stopColor="#B9D4FF" /></linearGradient>
          <linearGradient id="login-wave-two" x1="1" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#B8D3FF" stopOpacity=".8" /><stop offset="1" stopColor="#E8F1FF" stopOpacity=".15" /></linearGradient>
          <linearGradient id="login-wave-three" x1="0" x2="1"><stop offset="0" stopColor="#8DB8FF" stopOpacity=".32" /><stop offset="1" stopColor="#DCEAFF" stopOpacity=".1" /></linearGradient>
        </defs>
        <g ref={(node) => { if (node) waveGroupsRef.current[0] = node; }}><path d="M-80 630 C 170 510, 280 760, 540 630 S 930 500, 1190 610 S 1450 700, 1550 580 L1550 980 L-80 980Z" fill="url(#login-wave-one)" /></g>
        <g ref={(node) => { if (node) waveGroupsRef.current[1] = node; }}><path d="M-100 720 C 210 580, 390 820, 690 690 S 1030 550, 1320 700 S 1510 760, 1580 690 L1580 980 L-100 980Z" fill="url(#login-wave-two)" /></g>
        <g ref={(node) => { if (node) waveGroupsRef.current[2] = node; }}><path d="M-100 785 C 180 670, 360 875, 660 760 S 1050 650, 1370 785 S 1510 820, 1580 760 L1580 980 L-100 980Z" fill="url(#login-wave-three)" /></g>
      </svg>

      <div ref={cardRef} className="relative w-full max-w-[430px] rounded-[26px] border border-white/75 bg-white/80 p-5 shadow-[0_24px_80px_rgba(34,79,145,0.16)] backdrop-blur-xl sm:p-7">
        <div ref={brandRef} className="flex flex-col items-center text-center">
          <div className="grid h-14 w-14 place-items-center rounded-2xl bg-[#101C32] text-[#D6A85B] shadow-[0_10px_24px_rgba(16,28,50,0.2)]"><span className="text-sm font-black tracking-[-0.08em]">G2C</span></div>
          <div className="mt-3 flex items-center gap-2"><span className="text-lg font-extrabold tracking-[0.08em] text-[#17243B]">G2C CONSTRUCTION</span></div>
          <p className="mt-1 text-[10px] font-semibold tracking-[0.2em] text-[#69768B]">CONSTRUCTION MANAGEMENT ERP</p>
        </div>

        <div ref={headingRef} className="mt-6 text-center"><h1 className="text-[26px] font-extrabold tracking-[-0.03em] text-[#17243B]">Welcome back</h1><p className="mt-1 text-sm text-[#69768B]">Sign in to continue to your workspace.</p></div>

        <div className="relative mt-5 grid grid-cols-3 rounded-xl border border-[#E5EAF2] bg-[#F5F8FD] p-1" role="tablist" aria-label="Login type">
          <div ref={selectorIndicatorRef} aria-hidden="true" className="pointer-events-none absolute bottom-1 left-1 top-1 w-[calc(33.333%_-_0.25rem)] rounded-lg bg-white shadow-[0_2px_8px_rgba(25,66,128,0.12)]" />
          {portalOptions.map(({ id, label, icon: Icon }) => <button key={id} type="button" role="tab" aria-label={`${label} Login`} aria-selected={portal === id} onClick={() => choosePortal(id)} className={cn("relative z-10 flex h-9 items-center justify-center gap-1.5 rounded-lg px-1 text-xs font-semibold transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-[#345CF4]/50", portal === id ? "text-[#345CF4]" : "text-[#69768B] hover:text-[#17243B]")}><Icon size={14} />{label}</button>)}
        </div>

        <form ref={rolePanelRef} className="mt-5" onSubmit={submit} aria-label={portalTitle}>
          {error && <div className="mb-3"><ErrorNotice message={error} /></div>}
          <div ref={fieldsRef} className="space-y-3.5">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-[#344054]" htmlFor="login-identifier">{identifierLabel}</label>
              <div className="relative"><IdentifierIcon size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#8F9CAE]" /><input id="login-identifier" aria-label={portal === "ADMIN" ? "Email address" : identifierLabel} type={portal === "ADMIN" ? "email" : "text"} autoComplete="username" required value={identifier} onChange={(event) => setIdentifier(event.target.value)} placeholder={identifierPlaceholder} className="h-11 w-full rounded-xl border border-[#DCE4F0] bg-white/70 pl-10 pr-3 text-sm text-[#17243B] outline-none transition placeholder:text-[#A0ACBD] focus:border-[#6D94F5] focus:ring-2 focus:ring-[#6D94F5]/15" /></div>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-[#344054]" htmlFor="login-password">Password</label>
              <div className="relative"><LockKeyhole size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#8F9CAE]" /><input id="login-password" aria-label="Password" type={showPassword ? "text" : "password"} autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Enter your password" className="h-11 w-full rounded-xl border border-[#DCE4F0] bg-white/70 pl-10 pr-11 text-sm text-[#17243B] outline-none transition placeholder:text-[#A0ACBD] focus:border-[#6D94F5] focus:ring-2 focus:ring-[#6D94F5]/15" /><button type="button" tabIndex={-1} aria-label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword((value) => !value)} className="absolute right-2.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-[#8F9CAE] transition hover:bg-[#F1F5FB] hover:text-[#345CF4] focus:outline-none focus-visible:ring-1 focus-visible:ring-[#345CF4]/40">{showPassword ? <EyeOff size={16} /> : <Eye size={16} />}</button></div>
            </div>
          </div>
          <button ref={signInButtonRef} type="submit" disabled={busy} onMouseEnter={(event) => animateButton(event, "enter")} onMouseLeave={(event) => animateButton(event, "leave")} onMouseDown={(event) => animateButton(event, "down")} onMouseUp={(event) => animateButton(event, "up")} className="relative mt-5 flex h-11 w-full items-center justify-center overflow-hidden rounded-xl bg-[#345CF4] text-sm font-bold text-white shadow-[0_8px_18px_rgba(52,92,244,0.24)] transition-[background-color,box-shadow] hover:bg-[#2347D6] hover:shadow-[0_10px_22px_rgba(52,92,244,0.3)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/40 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"><span ref={shineRef} aria-hidden="true" className="pointer-events-none absolute inset-y-0 -left-1/3 w-1/4 -skew-x-12 bg-white/25" />{busy ? "Signing in…" : "Sign in to Workspace"}</button>
        </form>

        <p className="mt-5 text-center text-[11px] leading-5 text-[#7A8799]">Need help? Contact an authorized system administrator.</p>
      </div>
    </main>
  );
}
