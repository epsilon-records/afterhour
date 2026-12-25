<script lang="ts">
	import { onMount } from 'svelte';
	import { panelApi, askReason, formatDate } from '$lib/admin/api';
	import type {
		PanelSettings,
		RateLimitOverride,
		SettingChange,
		AdminToken
	} from '$lib/admin/types';

	let settings = $state<PanelSettings | null>(null);
	let defaults = $state<PanelSettings | null>(null);
	let rateLimits = $state<Record<string, { max: number; windowSeconds: number }>>({});
	let history = $state<SettingChange[]>([]);
	let tokens = $state<AdminToken[]>([]);
	let envTokenActive = $state(false);
	let error = $state('');
	let notice = $state('');
	let busy = $state('');
	let newToken = $state('');

	// Local editing state.
	let overrides = $state<Record<string, RateLimitOverride>>({});
	let flags = $state<{ name: string; value: boolean }[]>([]);
	let quests = $state({
		enabled: false,
		streak_days: 3,
		min_account_age_hours: 24,
		monthly_budget_sats: 100000
	});

	async function load() {
		try {
			const [s, t] = await Promise.all([
				panelApi.get<{
					settings: PanelSettings;
					defaults: PanelSettings;
					history: SettingChange[];
					rate_limits: Record<string, { max: number; windowSeconds: number }>;
				}>('settings'),
				panelApi.get<{ tokens: AdminToken[]; env_token_active: boolean }>('tokens')
			]);
			settings = s.settings;
			defaults = s.defaults;
			rateLimits = s.rate_limits;
			history = s.history;
			overrides = { ...s.settings.rate_limits };
			flags = Object.entries(s.settings.feature_flags).map(([name, value]) => ({ name, value }));
			quests = { ...s.settings.quests };
			tokens = t.tokens;
			envTokenActive = t.env_token_active;
		} catch (err) {
			error = (err as Error).message;
		}
	}
	onMount(load);

	async function save(key: string, value: unknown, fallback: string) {
		const reason = askReason(`Change ${key}?`) ?? fallback;
		busy = key;
		error = '';
		notice = '';
		try {
			const res = await panelApi.post<{ settings: PanelSettings }>('settings', {
				key,
				value,
				reason
			});
			settings = res.settings;
			overrides = { ...res.settings.rate_limits };
			flags = Object.entries(res.settings.feature_flags).map(([name, value]) => ({ name, value }));
			quests = { ...res.settings.quests };
			notice = `${key} updated — recorded with your account and reason.`;
			const s = await panelApi.get<{ history: SettingChange[] }>('settings');
			history = s.history;
		} catch (err) {
			error = (err as Error).message;
		} finally {
			busy = '';
		}
	}

	function setOverride(action: string, field: 'max' | 'windowSeconds', raw: string) {
		const current = overrides[action] ?? {
			max: rateLimits[action]?.max ?? 10,
			windowSeconds: rateLimits[action]?.windowSeconds ?? 60
		};
		const num = Math.max(1, Math.round(Number(raw) || current[field]));
		overrides[action] = { ...current, [field]: num };
	}

	function addFlag() {
		const name = window.prompt('Flag name (lowercase, e.g. realtime_rooms):');
		if (!name?.trim()) return;
		if (flags.some((f) => f.name === name.trim())) return;
		flags = [...flags, { name: name.trim(), value: false }];
	}
	function removeFlag(name: string) {
		flags = flags.filter((f) => f.name !== name);
	}

	async function rotate() {
		const reason = askReason('Rotate the operator admin token?');
		if (!reason) return;
		busy = 'token';
		try {
			const res = await panelApi.post<{ token: string }>('tokens', { label: reason.slice(0, 40) });
			newToken = res.token;
			const t = await panelApi.get<{ tokens: AdminToken[]; env_token_active: boolean }>('tokens');
			tokens = t.tokens;
		} catch (err) {
			error = (err as Error).message;
		} finally {
			busy = '';
		}
	}

	async function revoke(token: AdminToken) {
		if (
			!window.confirm(`Revoke token “${token.label}”? Operator API calls with it stop immediately.`)
		)
			return;
		busy = token.id;
		try {
			await panelApi.del(`tokens/${token.id}`);
			const t = await panelApi.get<{ tokens: AdminToken[]; env_token_active: boolean }>('tokens');
			tokens = t.tokens;
		} catch (err) {
			error = (err as Error).message;
		} finally {
			busy = '';
		}
	}

	function parseValue(value: string | null): string {
		if (value === null) return '—';
		try {
			const v = JSON.parse(value);
			return typeof v === 'object' ? JSON.stringify(v) : String(v);
		} catch {
			return value;
		}
	}
</script>

{#if error}<div class="ah-error">{error}</div>{/if}
{#if notice}<div class="ah-ok">{notice}</div>{/if}

{#if settings}
	<div class="ah-card">
		<h2>Signups</h2>
		<div class="ah-row">
			<span class="ah-pill {settings?.signup_open ? 'on' : 'off'}">
				{settings?.signup_open ? 'Open' : 'Closed'}
			</span>
			<button
				class="ah-btn"
				disabled={Boolean(busy)}
				onclick={() =>
					save(
						'signup_open',
						!settings?.signup_open,
						settings?.signup_open ? 'Close new signups' : 'Reopen new signups'
					)}
			>
				{settings?.signup_open ? 'Close signups' : 'Open signups'}
			</button>
			<span class="ah-muted">
				Closes agent registration and first-time human sign-in. Existing accounts can still sign in.
			</span>
		</div>
	</div>

	<div class="ah-card">
		<h2>Feature flags</h2>
		<p class="ah-muted">
			Boolean flags read by features via the settings API (e.g. quests module).
		</p>
		{#if flags.length}
			<table class="ah-table">
				<tbody>
					{#each flags as flag (flag.name)}
						<tr>
							<td><code>{flag.name}</code></td>
							<td>
								<button class="ah-btn" onclick={() => (flag.value = !flag.value)}>
									{flag.value ? 'on' : 'off'}
								</button>
							</td>
							<td
								><button class="ah-btn danger" onclick={() => removeFlag(flag.name)}>Remove</button
								></td
							>
						</tr>
					{/each}
				</tbody>
			</table>
		{:else}
			<p class="ah-muted">No flags set.</p>
		{/if}
		<div class="ah-row">
			<button class="ah-btn" onclick={addFlag}>Add flag</button>
			<button
				class="ah-btn primary"
				disabled={Boolean(busy)}
				onclick={() =>
					save(
						'feature_flags',
						Object.fromEntries(flags.map((f) => [f.name, f.value])),
						'Update feature flags'
					)}
			>
				Save flags
			</button>
		</div>
	</div>

	<div class="ah-card">
		<h2>Quest settings</h2>
		<p class="ah-muted">
			Tuning for the afterhour.quest module (mirrors AFTERHOUR_QUEST and its reward limits).
		</p>
		<div class="ah-row">
			<button class="ah-btn" onclick={() => (quests.enabled = !quests.enabled)}>
				Quests {quests.enabled ? 'on' : 'off'}
			</button>
			<label class="ah-muted">
				Streak days
				<input class="ah-input" type="number" min="1" max="30" bind:value={quests.streak_days} />
			</label>
			<label class="ah-muted">
				Min account age (h)
				<input class="ah-input" type="number" min="0" bind:value={quests.min_account_age_hours} />
			</label>
			<label class="ah-muted">
				Monthly sats budget
				<input class="ah-input" type="number" min="0" bind:value={quests.monthly_budget_sats} />
			</label>
			<button
				class="ah-btn primary"
				disabled={Boolean(busy)}
				onclick={() => save('quests', quests, 'Update quest settings')}
			>
				Save quests
			</button>
		</div>
	</div>
{/if}

<div class="ah-card">
	<h2>Rate limits</h2>
	<p class="ah-muted">
		Overrides the built-in per-action limits. Empty fields use the default in parentheses.
	</p>
	{#if defaults}
		<table class="ah-table">
			<thead><tr><th>Action</th><th>Max</th><th>Window (s)</th></tr></thead>
			<tbody>
				{#each Object.entries(rateLimits) as [action, base] (action)}
					<tr>
						<td><code>{action}</code></td>
						<td>
							<input
								class="ah-input"
								type="number"
								min="1"
								placeholder={String(base.max)}
								value={overrides[action]?.max ?? ''}
								oninput={(e) => setOverride(action, 'max', e.currentTarget.value)}
							/>
						</td>
						<td>
							<input
								class="ah-input"
								type="number"
								min="1"
								placeholder={String(base.windowSeconds)}
								value={overrides[action]?.windowSeconds ?? ''}
								oninput={(e) => setOverride(action, 'windowSeconds', e.currentTarget.value)}
							/>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
		<div class="ah-row">
			<button
				class="ah-btn primary"
				disabled={Boolean(busy)}
				onclick={() => save('rate_limits', overrides, 'Update rate limits')}
			>
				Save rate limits
			</button>
		</div>
	{/if}
</div>

<div class="ah-card">
	<h2>Operator API token</h2>
	<p class="ah-muted">
		The <code>/api/admin</code> operator token. Rotate mints a new one (shown once); the environment
		token {envTokenActive ? 'is active' : 'is not set'}.
	</p>
	{#if newToken}
		<div class="ah-ok">New token (shown once): <code>{newToken}</code></div>
	{/if}
	<button class="ah-btn" disabled={Boolean(busy)} onclick={rotate}>Rotate token</button>
	{#if tokens.length}
		<table class="ah-table">
			<thead
				><tr
					><th>Label</th><th>Created by</th><th>Created</th><th>Last used</th><th>Status</th><th
					></th></tr
				></thead
			>
			<tbody>
				{#each tokens as token (token.id)}
					<tr>
						<td>{token.label}</td>
						<td>{token.created_by}</td>
						<td>{formatDate(token.created_at)}</td>
						<td>{formatDate(token.last_used_at)}</td>
						<td>
							<span class="ah-pill {token.revoked_at ? 'off' : 'on'}">
								{token.revoked_at ? 'revoked' : 'active'}
							</span>
						</td>
						<td>
							{#if !token.revoked_at}
								<button class="ah-btn danger" disabled={Boolean(busy)} onclick={() => revoke(token)}
									>Revoke</button
								>
							{/if}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/if}
</div>

<div class="ah-card">
	<h2>Configuration history</h2>
	{#if history.length}
		<table class="ah-table">
			<thead
				><tr><th>When</th><th>Key</th><th>Old</th><th>New</th><th>Who</th><th>Why</th></tr></thead
			>
			<tbody>
				{#each history as h (h.id)}
					<tr>
						<td>{formatDate(h.created_at)}</td>
						<td><code>{h.key}</code></td>
						<td class="ah-muted">{parseValue(h.old_value).slice(0, 60)}</td>
						<td>{parseValue(h.new_value).slice(0, 60)}</td>
						<td>{h.actor_label}</td>
						<td class="ah-muted">{h.reason ?? '—'}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{:else}
		<p class="ah-muted">No configuration changes yet.</p>
	{/if}
</div>
