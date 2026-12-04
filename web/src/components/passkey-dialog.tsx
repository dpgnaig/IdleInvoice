import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { startRegistration, browserSupportsWebAuthn } from '@simplewebauthn/browser';
import { toast } from '@/components/ui/sonner';
import { Fingerprint, Loader2, Trash2 } from 'lucide-react';
import { api, apiErrorMessage } from '@/lib/api';
import { endpoints } from '@/lib/endpoints';
import { formatDate } from '@/lib/utils';
import { Dialog, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface PasskeyRow {
  id: number;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export function PasskeyDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const supported = browserSupportsWebAuthn();

  const list = useQuery({
    queryKey: ['passkeys'],
    enabled: open,
    queryFn: async () => (await api.get<{ data: PasskeyRow[] }>(endpoints.auth.passkeys)).data.data,
  });

  const add = useMutation({
    mutationFn: async () => {
      const { data: opt } = await api.post<{
        challengeId: string;
        options: Parameters<typeof startRegistration>[0]['optionsJSON'];
      }>(endpoints.auth.passkeyRegisterOptions);
      const response = await startRegistration({ optionsJSON: opt.options });
      await api.post(endpoints.auth.passkeyRegisterVerify, {
        challengeId: opt.challengeId,
        response,
        name: name.trim() || undefined,
      });
    },
    onSuccess: () => {
      toast.success('Đã thêm passkey');
      setName('');
      void qc.invalidateQueries({ queryKey: ['passkeys'] });
    },
    onError: (e) => {
      if (e instanceof DOMException && e.name === 'NotAllowedError') return;
      toast.error(apiErrorMessage(e));
    },
  });

  const remove = useMutation({
    mutationFn: async (id: number) => api.delete(endpoints.auth.passkey(id)),
    onSuccess: () => {
      toast.success('Đã xóa passkey');
      void qc.invalidateQueries({ queryKey: ['passkeys'] });
    },
    onError: (e) => toast.error(apiErrorMessage(e)),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Passkey"
      description="Đăng nhập nhanh bằng vân tay, khuôn mặt hoặc khóa bảo mật của thiết bị."
    >
      <div className="grid gap-4">
        {!supported && (
          <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            Trình duyệt này không hỗ trợ passkey.
          </p>
        )}

        <ul className="grid gap-2">
          {list.data?.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 rounded-md border px-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{p.name || 'Passkey'}</p>
                <p className="text-xs text-muted-foreground">
                  Tạo {formatDate(p.createdAt)}
                  {p.lastUsedAt ? ` · dùng lần cuối ${formatDate(p.lastUsedAt)}` : ' · chưa dùng'}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Xóa passkey"
                disabled={remove.isPending}
                onClick={() => remove.mutate(p.id)}
              >
                <Trash2 className="h-4 w-4 text-destructive" />
              </Button>
            </li>
          ))}
          {list.data?.length === 0 && (
            <li className="text-sm text-muted-foreground">Bạn chưa đăng ký passkey nào.</li>
          )}
        </ul>

        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (supported) add.mutate();
          }}
        >
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Tên gợi nhớ, ví dụ: Laptop văn phòng"
            maxLength={100}
            aria-label="Tên passkey"
          />
          <Button type="submit" disabled={!supported || add.isPending}>
            {add.isPending ? <Loader2 className="animate-spin" /> : <Fingerprint />}
            Thêm
          </Button>
        </form>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Đóng
          </Button>
        </DialogFooter>
      </div>
    </Dialog>
  );
}
