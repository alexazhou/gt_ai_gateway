import { describe, expect, it } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { mount } from '@vue/test-utils';
import PriceConfig from './PriceConfig.vue';
import type { ModelPrices } from '@/types/model';

// 受控折叠桩：头部点击时发出 toggled 的 change，由 PriceConfig 决定是否收起
const CollapseStub = defineComponent({
    props: { activeKey: { type: Array as () => string[], default: () => [] } },
    emits: ['change', 'update:activeKey'],
    computed: {
        expanded() {
            return this.activeKey.includes('billing');
        },
    },
    template: `
        <div>
            <div class="collapse-header" @click="$emit('change', expanded ? [] : ['billing'])">header</div>
            <div v-if="expanded" class="collapse-content"><slot /></div>
        </div>
    `,
});

const CollapsePanelStub = defineComponent({
    template: '<div><slot /></div>',
});

const RadioGroupStub = defineComponent({
    template: '<div><slot /></div>',
});

const TooltipStub = defineComponent({
    template: '<span><slot /></span>',
});

const ButtonStub = defineComponent({
    emits: ['click'],
    template: '<button v-bind="$attrs" @click="$emit(\'click\')"><slot /></button>',
});

const InputStub = defineComponent({
    props: {
        value: { type: String, default: undefined },
        status: { type: String, default: undefined },
    },
    emits: ['update:value'],
    template: '<input :value="value" :data-status="status" @input="$emit(\'update:value\', $event.target.value)" />',
});

const global = {
    components: {
        ACollapse: CollapseStub,
        ACollapsePanel: CollapsePanelStub,
        ARadioGroup: RadioGroupStub,
        ATooltip: TooltipStub,
        AButton: ButtonStub,
        AInput: InputStub,
    },
    stubs: {
        ARadioButton: true,
        ATag: true,
        AInputNumber: true,
        ASelect: true,
        ASelectOption: true,
        ATimePicker: true,
        ArrowDownOutlined: true,
        ArrowUpOutlined: true,
        CloseOutlined: true,
        DeleteOutlined: true,
        EditOutlined: true,
        InfoCircleOutlined: true,
        PlusOutlined: true,
    },
};

function mountEditor(prices: ModelPrices) {
    const state = ref<ModelPrices>(prices);
    const wrapper = mount(defineComponent({
        setup() {
            return () => h(PriceConfig, {
                mode: 'edit',
                prices: state.value,
                'onUpdate:prices': (next: ModelPrices) => {
                    state.value = next;
                },
            });
        },
    }), { global });
    return { wrapper, state };
}

describe('PriceConfig', () => {
    it('blocks collapsing price settings while a tidal window is unnamed', async () => {
        // 空白初始时段：切换到潮汐计价后直接进入编辑态
        const { wrapper } = mountEditor({
            strategy: 'tidal',
            price_config: { windows: [{ rates: {} }] },
        });

        // 展开
        await wrapper.get('.collapse-header').trigger('click');
        expect(wrapper.find('.collapse-content').exists()).toBe(true);

        // 未命名 → 收起被拦：保持展开并在时段卡片上提示
        await wrapper.get('.collapse-header').trigger('click');
        expect(wrapper.find('.collapse-content').exists()).toBe(true);
        expect(wrapper.text()).toContain('请填写时段名称');

        // 填写名称后可正常收起
        await wrapper.get('input').setValue('峰时');
        await wrapper.get('.collapse-header').trigger('click');
        expect(wrapper.find('.collapse-content').exists()).toBe(false);
    });

    it('collapses freely for flat pricing', async () => {
        const { wrapper } = mountEditor({
            strategy: 'flat',
            price_config: { input: 1 },
        });

        await wrapper.get('.collapse-header').trigger('click');
        expect(wrapper.find('.collapse-content').exists()).toBe(true);

        await wrapper.get('.collapse-header').trigger('click');
        expect(wrapper.find('.collapse-content').exists()).toBe(false);
    });
});
