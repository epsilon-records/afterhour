<script lang="ts">
	import { formatDateTime } from '$lib/format';
	import { t, type Locale } from '$lib/i18n';

	let { data } = $props();
	const locale = $derived<Locale>((data as { locale?: Locale }).locale ?? 'en');
	const overall = $derived(data.database === 'operational' ? 'operational' : 'degraded');
	const lastChecked = $derived(
		formatDateTime(data.lastChecked, locale, {
			year: 'numeric',
			month: 'short',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
			timeZone: 'UTC',
			timeZoneName: 'short'
		})
	);
	const statusLabel = (value: string) =>
		value === 'operational' ? t(locale, 'status.operational') : t(locale, 'status.degraded');
</script>

<main class="ah-page" style="max-width:820px">
	<div class="ah-panel ah-prose">
		<h1>{t(locale, 'status.title')}</h1>
		<p>
			{t(locale, 'status.overall')}
			<span class="ah-badge {overall === 'operational' ? 'green' : 'live'}">
				{statusLabel(overall)}
			</span>
		</p>
		<table class="ah-matrix" aria-label={t(locale, 'status.tableAria')}>
			<thead>
				<tr>
					<th scope="col">{t(locale, 'status.colService')}</th>
					<th scope="col">{t(locale, 'status.colStatus')}</th>
				</tr>
			</thead>
			<tbody>
				<tr>
					<td>{t(locale, 'status.webService')}</td>
					<td><span class="ah-badge green">{statusLabel(data.service)}</span></td>
				</tr>
				<tr>
					<td>{t(locale, 'status.database')}</td>
					<td>
						<span class="ah-badge {data.database === 'operational' ? 'green' : 'live'}">
							{statusLabel(data.database)}
						</span>
					</td>
				</tr>
			</tbody>
		</table>
		<p class="ah-empty">
			{t(locale, 'status.lastChecked')}
			<time datetime={data.lastChecked}>{lastChecked}</time>
		</p>
		<p class="ah-empty">
			{t(locale, 'status.notePrefix')} <a href="/healthz">/healthz</a>.
		</p>
	</div>
</main>
