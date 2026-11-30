'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { AuthCard } from '@/components/auth-form';

/**
 * An existing account was invited to a business. Nothing changes until the invitee chooses here;
 * the API only acts on invitations addressed to the signed-in user.
 */
function AcceptInvite() {
  const id = useSearchParams().get('id') ?? '';
  const router = useRouter();
  const qc = useQueryClient();
  const [busy, setBusy] = React.useState<'accept' | 'decline' | null>(null);
  const [result, setResult] = React.useState<{ ok: boolean; message: string } | null>(null);

  const act = async (kind: 'accept' | 'decline') => {
    setBusy(kind);
    try {
      const res = await api<{ tenantId?: string; businessName?: string }>(
        `/invitations/${encodeURIComponent(id)}/${kind}`,
        {
          method: 'POST',
        },
      );
      if (kind === 'accept' && res.tenantId) {
        await api('/auth/switch-tenant', { method: 'POST', body: { tenantId: res.tenantId } });
        qc.clear();
        router.replace('/dashboard');
        return;
      }
      setResult({ ok: true, message: 'Invitation declined. You were not added to that business.' });
    } catch (err) {
      setResult({ ok: false, message: errorMessage(err) ?? 'Something went wrong.' });
    } finally {
      setBusy(null);
    }
  };

  if (!id) {
    return (
      <AuthCard title="This link is incomplete">
        <p className="mb-5 text-sm text-muted-foreground">
          Open the link from your invitation email again.
        </p>
        <Button asChild className="w-full">
          <Link href="/dashboard">Go to dashboard</Link>
        </Button>
      </AuthCard>
    );
  }

  if (result) {
    return (
      <AuthCard title={result.ok ? 'Done' : 'We could not complete that'}>
        <p className="mb-5 text-sm text-muted-foreground">{result.message}</p>
        <Button asChild className="w-full">
          <Link href="/dashboard">Go to dashboard</Link>
        </Button>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Business invitation">
      <p className="mb-5 text-sm text-muted-foreground">
        You were invited to join a business on HisabKhata. Accept only if you know who sent it.
      </p>
      <div className="flex gap-3">
        <Button className="flex-1" disabled={!!busy} onClick={() => act('accept')}>
          {busy === 'accept' ? 'Joining…' : 'Accept'}
        </Button>
        <Button
          className="flex-1"
          variant="outline"
          disabled={!!busy}
          onClick={() => act('decline')}
        >
          {busy === 'decline' ? 'Declining…' : 'Decline'}
        </Button>
      </div>
    </AuthCard>
  );
}

export default function AcceptInvitePage() {
  return (
    <React.Suspense>
      <AcceptInvite />
    </React.Suspense>
  );
}
