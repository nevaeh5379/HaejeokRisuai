<script lang="ts">
  import {
    HomeIcon,
    LayoutGridIcon,
    SearchIcon,
    Settings,
    ShellIcon,
  } from "@lucide/svelte";
  import { additionalHamburgerMenu } from "../../ts/core/stores.svelte";
  import BarIcon from "./BarIcon.svelte";
  import PluginDefinedIcon from "../Others/PluginDefinedIcon.svelte";

  interface Props {
    placement: "top" | "bottom";
    onSettings: () => void;
    onHome: () => void;
    onPlayground: () => void;
    onSearch: () => void;
    onPlugin: (menu: (typeof additionalHamburgerMenu)[number]) => void;
    onGrid: () => void;
  }

  let {
    placement,
    onSettings,
    onHome,
    onPlayground,
    onSearch,
    onPlugin,
    onGrid,
  }: Props = $props();

  let placementClass = $derived(
    placement === "top"
      ? "rs-sidebar-menu-popover absolute w-20 min-w-20 flex border-b-selected border-b bg-bgcolor flex-col items-center pt-2 rounded-b-md z-20 pb-2"
      : "rs-sidebar-menu-popover absolute bottom-full w-20 min-w-20 flex border-t-selected border-t bg-bgcolor flex-col items-center pt-2 rounded-t-md z-20 pb-2",
  );
</script>

<div class={placementClass}>
  <BarIcon
    onClick={onSettings}
    data-testid={placement === "top" ? "settings-button" : undefined}
  >
    <Settings />
  </BarIcon>
  <div class="rs-sidebar-menu-gap mt-2"></div>
  <BarIcon onClick={onHome}>
    <HomeIcon />
  </BarIcon>
  <div class="rs-sidebar-menu-gap mt-2"></div>
  <BarIcon onClick={onPlayground}>
    <ShellIcon />
  </BarIcon>
  <div class="rs-sidebar-menu-gap mt-2"></div>
  <BarIcon onClick={onSearch}>
    <SearchIcon />
  </BarIcon>
  {#each additionalHamburgerMenu as menu (menu.id)}
    <div class="rs-sidebar-menu-gap mt-2"></div>
    <BarIcon
      onClick={() => {
        onPlugin(menu);
      }}
    >
      <PluginDefinedIcon ico={menu} />
    </BarIcon>
  {/each}
  <div class="rs-sidebar-menu-gap mt-2"></div>
  <BarIcon onClick={onGrid}>
    <LayoutGridIcon />
  </BarIcon>
</div>
