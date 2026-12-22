// 配方页上既不在原料格、也不在产物格的那些格子（导出的 other）是什么意思。
//
// NEI 的每个页自己决定往 other 里放什么：林业离心机放的是产物，SAG 磨粉机放的是副产物，奥术合成放的是要付的源质，
// 熔炉放的是轮流展示的燃料。导出器照抄画面，不知道含义，所以含义在这里一页一页写明；这是唯一写它的地方。
// 每一页都是看着真实数据（2.9.2）定的。没写的页是 shown：原样告诉读的人这一页还画着什么，不替它解释，也不当没有。
// 神秘复制（ReplicatorHandler）特意不写：它列的是哪些东西能复制，不是从那里能得到什么。

export const VENDING_HANDLER = 'com.cubefury.vendingmachine.integration.nei.NeiRecipeHandler'
export const MOB_PAGE = 'com.kuba6000.mobsinfo.nei.MobHandler'
export const VILLAGER_PAGE = 'com.kuba6000.mobsinfo.nei.VillagerTradesHandler'

/**
 * 一格是什么：
 * input    就是原料，每次用掉写着的个数：并进 in；
 * kept     要放在机器里、不用掉的：并进 in，个数 0（和模具一样）；
 * needs    还要有，但不能按写着的个数算料（源质不是物品，玻璃化成一缸液，方块摆在旁边）：单独提醒，总料不加；
 * gives    也会得到，但概率没有导出；
 * example  只是示例（燃料）；
 * shown    没弄清，原样列出。
 * input 和 kept 要看过那个 mod 的代码才写。
 */
export type SlotRole = 'input' | 'kept' | 'needs' | 'gives' | 'example' | 'shown'

/**
 * product 就是这一页的产物，个数是准的，和 out 一样算；vein、small 是地里长的矿（deposits.ts）；
 * 其余按格写：第几格是什么，最后一个管到底。
 */
export type PageRole = 'product' | 'vein' | 'small' | readonly SlotRole[]

const PAGES: readonly (readonly [role: PageRole, pages: readonly string[]])[] = [
  ['product', [VENDING_HANDLER]],
  [['gives'], [
    'crazypants.enderio.nei.SagMillRecipeHandler', // SAG 磨粉机的副产物
    'crazypants.enderio.nei.SoulBinderRecipeHandler', // 还回来的空灵魂瓶
    'net.bdew.neiaddons.forestry.bees.BeeProduceHandler', // 蜜蜂的特产
    'forestry.factory.recipes.nei.NEIHandlerCentrifuge',
    'binnie.extratrees.nei.NEIHandlerLumbermill',
    'alkalus.main.nei.NEI_Handler_Distillery',
    'witchinggadgets.client.nei.NEIInfernalBlastfurnaceHandler',
    'com.gtnewhorizon.cropsnh.compatibility.NEI.NEICropsNHCropHandler', // 作物的收成
    'thaumic.tinkerer.client.nei.NEIInfusedSeedRecipeHandler',
    MOB_PAGE, // 生物掉落
    'com.kuba6000.mobsinfo.nei.MobHandlerInfernal',
    'com.kuba6000.mobsinfo.nei.MobHandlerFishing',
    'com.pam.harvestcraft.GardenRecipeHandler',
    'com.pam.harvestcraft.AnimalTrapRecipeHandler',
    'com.pam.harvestcraft.FishTrapRecipeHandler',
    'enhancedlootbags',
    'WayofTime.alchemicalWizardry.client.nei.NEIMeteorRecipeHandler', // 陨星带来的方块
    VILLAGER_PAGE,
  ]],
  [['needs'], [
    // 奥术合成、换杖柄杖端：要付的源质
    'com.gtnewhorizons.aspectrecipeindex.nei.arcaneworkbench.ShapedArcaneRecipeHandler',
    'com.gtnewhorizons.aspectrecipeindex.nei.arcaneworkbench.ShapelessArcaneRecipeHandler',
    'com.gtnewhorizons.aspectrecipeindex.nei.arcaneworkbench.WandRecipeHandler',
    'dev.rndmorris.salisarcana.common.compat.nei.WandCoreSubstitutionHandler',
    'dev.rndmorris.salisarcana.common.compat.nei.WandCapSubstitutionHandler',
    'vazkii.botania.client.integration.nei.recipe.RecipeHandlerManaPool', // 魔力池下面的催化器
    'com.gtnewhorizon.cropsnh.compatibility.NEI.NEICropsNHCropstickBreedingHandler', // 种在什么土上
    'forestry.factory.recipes.nei.NEIHandlerFabricator', // 熔成玻璃液的那一格
  ]],
  [['input'], ['lumien.randomthings.Handler.ModCompability.NEI.ImbuingStationRecipeHandler']], // 三样配料，各用掉一个
  [['kept'], ['WayofTime.alchemicalWizardry.client.nei.NEIAlchemyRecipeHandler']], // 气血宝珠，列着的哪一级都行
  ['vein', ['gtneioreplugin.plugin.gregtech5.PluginGT5VeinStat']],
  ['small', ['gtneioreplugin.plugin.gregtech5.PluginGT5SmallOreStat']],
  [['example'], [
    'codechicken.nei.recipe.FurnaceRecipeHandler',
    'codechicken.nei.recipe.FuelRecipeHandler',
    'ganymedes01.etfuturum.compat.nei.BlastFurnaceRecipeHandler',
    'ganymedes01.etfuturum.compat.nei.SmokerRecipeHandler',
    'tonius.neiintegration.mods.railcraft.RecipeHandlerBlastFurnace',
  ]],
  [['example', 'gives', 'needs'], ['alkalus.main.nei.NEI_Handler_Oven']], // 燃料、各种“之息”、装它的黏土罐
  [['needs', 'gives'], ['forestry.factory.recipes.nei.NEIHandlerMoistener']], // 放进去发霉的东西、它变成的东西
  [['shown', 'gives'], ['bq_standard.integration.nei.QuestRecipeHandler', 'binnie.genetics.nei.SequencerRecipeHandler']], // 任务名、奖励；基因数据库、还回来的空白序列
]

const ROLE_OF = new Map(PAGES.flatMap(([role, pages]) => pages.map((page) => [page, role] as const)))
const UNKNOWN: readonly SlotRole[] = ['shown']

export const pageRole = (page: string): PageRole => ROLE_OF.get(page) ?? UNKNOWN

/** 按格写的页，第 n 格是什么。 */
export const slotRole = (roles: readonly SlotRole[], n: number): SlotRole => roles[Math.min(n, roles.length - 1)]!
