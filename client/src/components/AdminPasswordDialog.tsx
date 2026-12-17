import { useState, type FormEvent } from "react";
import { KeyRound } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { clearAppSessionToken, clearDevSession } from "@/const";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

export function AdminPasswordDialog({ email }: { email: string }) {
  const { client } = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<boolean | null>(null);

  function finish() {
    window.location.replace("/");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const currentPassword = String(data.get("current") ?? "");
    const newPassword = String(data.get("next") ?? "");
    if (newPassword !== data.get("confirm"))
      return setError("รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน");
    if (currentPassword === newPassword)
      return setError("กรุณาใช้รหัสผ่านที่ต่างจากเดิม");
    if (newPassword !== newPassword.trim())
      return setError("รหัสผ่านใหม่ต้องไม่มีช่องว่างหัวท้าย");
    setPending(true);
    setError("");
    try {
      // Call directly so the password is never stored in the query mutation cache.
      const result = await client.auth.changeAdminPassword.mutate({
        currentPassword,
        newPassword,
      });
      form.reset();
      clearAppSessionToken();
      clearDevSession();
      setDone(result.sessionsRevoked);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "เปลี่ยนรหัสผ่านไม่สำเร็จ กรุณาลองอีกครั้ง"
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (pending) return;
        if (!next && done !== null) return finish();
        setError("");
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">
          <KeyRound className="size-4" />
          เปลี่ยนรหัสผ่านแอดมิน
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {done === null ? "เปลี่ยนรหัสผ่านแอดมิน" : "เปลี่ยนรหัสผ่านแล้ว"}
          </DialogTitle>
          <DialogDescription>{email}</DialogDescription>
        </DialogHeader>
        {done !== null ? (
          <div className="space-y-4">
            <p>กรุณาเข้าสู่ระบบอีกครั้งด้วยรหัสผ่านใหม่</p>
            {!done && (
              <p role="alert" className="text-amber-800">
                ระบบยังยกเลิกการเข้าสู่ระบบในอุปกรณ์อื่นไม่สำเร็จ
                กรุณาออกจากระบบในอุปกรณ์เหล่านั้นด้วย
              </p>
            )}
            <Button className="w-full" onClick={finish}>
              กลับไปเข้าสู่ระบบ
            </Button>
          </div>
        ) : (
          <form className="space-y-4" onSubmit={submit}>
            <input
              type="hidden"
              name="username"
              autoComplete="username"
              value={email}
            />
            <div className="space-y-2">
              <Label htmlFor="admin-current">รหัสผ่านปัจจุบัน</Label>
              <Input
                required
                id="admin-current"
                name="current"
                autoComplete="current-password"
                type="password"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="admin-next">รหัสผ่านใหม่</Label>
              <Input
                required
                id="admin-next"
                name="next"
                autoComplete="new-password"
                type="password"
                minLength={12}
                maxLength={128}
                aria-describedby="admin-password-hint"
              />
              <p id="admin-password-hint" className="text-sm text-slate-600">
                ใช้ 12–128 ตัวอักษร ไม่มีช่องว่างหัวท้าย
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="admin-confirm">ยืนยันรหัสผ่านใหม่</Label>
              <Input
                required
                id="admin-confirm"
                name="confirm"
                autoComplete="new-password"
                type="password"
                minLength={12}
                maxLength={128}
              />
            </div>
            <p className="text-sm text-slate-600">
              ระบบอื่นที่ใช้บัญชี Supabase นี้จะใช้รหัสใหม่ด้วย
              หลังบันทึกต้องเข้าสู่ StudentBKGS อีกครั้งทุกอุปกรณ์
            </p>
            {error && (
              <p role="alert" className="text-sm text-red-700">
                {error}
              </p>
            )}
            <Button className="w-full" disabled={pending} type="submit">
              {pending ? "กำลังเปลี่ยนรหัสผ่าน…" : "บันทึกรหัสผ่านใหม่"}
            </Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
