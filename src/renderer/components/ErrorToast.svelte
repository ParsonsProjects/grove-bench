<script lang="ts">
  import { store } from '../stores/sessions.svelte.js';
  import Toast from './Toast.svelte';

  let { height = $bindable(0) }: { height?: number } = $props();
</script>

<!-- Keyed so a new error gets the full time, and the same one again. -->
{#key store.errorCount}
  {#if store.error}
    <Toast tone="danger" text={store.error} bind:height ondismiss={() => store.clearError()} />
  {/if}
{/key}
