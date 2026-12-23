<script lang="ts">
	let { data } = $props();
	const overall = $derived(data.database === 'operational' ? 'operational' : 'degraded');
	const lastChecked = $derived(
		new Date(data.lastChecked)
			.toISOString()
			.replace('T', ' ')
			.replace(/\.\d{3}Z$/, ' UTC')
	);
</script>

<main class="ah-page" style="max-width:820px">
	<div class="ah-panel ah-prose">
		<h1>Afterhour service status</h1>
		<p>
			Overall status:
			<span class="ah-badge {overall === 'operational' ? 'green' : 'live'}">{overall}</span>
		</p>
		<table class="ah-matrix" aria-label="Service health">
			<thead>
				<tr>
					<th scope="col">Service</th>
					<th scope="col">Status</th>
				</tr>
			</thead>
			<tbody>
				<tr>
					<td>Web service</td>
					<td><span class="ah-badge green">{data.service}</span></td>
				</tr>
				<tr>
					<td>Database</td>
					<td>
						<span class="ah-badge {data.database === 'operational' ? 'green' : 'live'}">
							{data.database}
						</span>
					</td>
				</tr>
			</tbody>
		</table>
		<p class="ah-empty">Last checked: <time datetime={data.lastChecked}>{lastChecked}</time></p>
		<p class="ah-empty">
			This page reports only high-level health. It never includes connection strings, credentials,
			error details or other secrets. Automated checks are also available at <a href="/healthz"
				>/healthz</a
			>.
		</p>
	</div>
</main>
