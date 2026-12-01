import { describe, expect, it } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { mount } from '@vue/test-utils';
import TidalWindowConfig from './TidalWindowConfig.vue';
import type { TidalWindow } from '@/types/model';

const ButtonStub = defineComponent({
    emits: ['click'],
    template: '<button v-bind="$attrs" @click="$emit(\'click\')"><slot /></button>',
});

const TooltipStub = defineComponent({
    template: '<span><slot /></span>',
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
        AButton: ButtonStub,
        ATooltip: TooltipStub,
        AInput: InputStub,
    },
    stubs: {
        AInputNumber: true,
        ASelect: true,
        ASelectOption: true,
        ATimePicker: true,
        ArrowDownOutlined: true,
        ArrowUpOutlined: true,
        CheckOutlined: true,
        DeleteOutlined: true,
        EditOutlined: true,
        InfoCircleOutlined: true,
        PlusOutlined: true,
    },
};

const namedWindows: TidalWindow[] = [
    { name: '峰时', condition: { days: [1, 2, 3, 4, 5], start: '09:00', end: '12:00' }, rates: { input: 1.5 } },
    { name: '其余时段', rates: { input: 1 } },
];

function mountEditor(windows: TidalWindow[] = namedWindows) {
    return mount(TidalWindowConfig, {
        props: { windows },
        global,
    });
}

// 带状态回流的挂载：模拟父组件把 update:windows 写回 props（编辑流程依赖回显）
function mountEditorWithState(initial: TidalWindow[]) {
    const state = ref<TidalWindow[]>(initial);
    const wrapper = mount({
        setup() {
            return () => h(TidalWindowConfig, {
                windows: state.value,
                'onUpdate:windows': (next: TidalWindow[]) => {
                    state.value = next;
                },
            });
        },
    }, { global });
    return { wrapper, state };
}

describe('TidalWindowConfig', () => {
    it('renders concise summaries in view state', () => {
        const wrapper = mountEditor();

        expect(wrapper.text()).toContain('峰时');
        expect(wrapper.text()).toContain('周一至周五 09:00–12:00');
        expect(wrapper.text()).toContain('输入 ¥1.5');
        // 查看态不渲染表单控件
        expect(wrapper.find('input').exists()).toBe(false);
    });

    it('opens a blank initial window in edit state (fresh tidal setup)', () => {
        const wrapper = mountEditor([{ rates: {} }]);

        expect(wrapper.find('input').exists()).toBe(true);
    });

    it('keeps loaded windows in view state even when unnamed', () => {
        // 打开已有配置的编辑框：一律查看态（未命名的显示「未命名」待点击补全）
        const wrapper = mountEditor([
            { condition: { start: '09:00', end: '12:00' }, rates: { input: 1 } },
            { name: '其余时段', rates: {} },
        ]);

        expect(wrapper.find('input').exists()).toBe(false);
        expect(wrapper.text()).toContain('未命名');
        expect(wrapper.text()).toContain('09:00–12:00');
    });

    it('toggles a named window between view and edit states', async () => {
        const wrapper = mountEditor();

        await wrapper.get('button[aria-label="编辑"]').trigger('click');
        expect(wrapper.find('input').exists()).toBe(true);

        await wrapper.get('button[aria-label="保存"]').trigger('click');
        expect(wrapper.find('input').exists()).toBe(false);
    });

    it('blocks saving an edit without a name, then passes once named', async () => {
        const { wrapper } = mountEditorWithState([{ rates: {} }]);

        // 未命名 → 保存被拦：报错并停留在编辑态
        await wrapper.get('button[aria-label="保存"]').trigger('click');
        expect(wrapper.text()).toContain('请填写时段名称');
        expect(wrapper.find('input').exists()).toBe(true);

        // 填写名称 → 报错清除，保存回到查看态摘要
        await wrapper.get('input').setValue('峰时');
        expect(wrapper.text()).not.toContain('请填写时段名称');

        await wrapper.get('button[aria-label="保存"]').trigger('click');
        expect(wrapper.find('input').exists()).toBe(false);
        expect(wrapper.text()).toContain('峰时');
    });

    it('canceling an edit restores the original window', async () => {
        const { wrapper, state } = mountEditorWithState([
            { name: '峰时', condition: { start: '09:00', end: '12:00' }, rates: { input: 1.5 } },
        ]);

        await wrapper.get('button[aria-label="编辑"]').trigger('click');
        await wrapper.get('input').setValue('改名');
        await wrapper.get('button[aria-label="取消"]').trigger('click');

        expect(wrapper.find('input').exists()).toBe(false);
        expect(state.value[0]?.name).toBe('峰时');
        expect(wrapper.text()).toContain('峰时');
    });

    it('canceling a newly added window removes it', async () => {
        const { wrapper, state } = mountEditorWithState(namedWindows);

        await wrapper.get('button:not([aria-label])').trigger('click');
        expect(wrapper.find('input').exists()).toBe(true);

        await wrapper.get('button[aria-label="取消"]').trigger('click');

        expect(wrapper.find('input').exists()).toBe(false);
        expect(state.value).toEqual(namedWindows);
    });

    it('blocks adding a window while an unnamed one is unfinished', async () => {
        const wrapper = mountEditor([{ rates: {} }]);

        await wrapper.get('button:not([aria-label])').trigger('click');

        expect(wrapper.emitted('update:windows')).toBeUndefined();
        expect(wrapper.text()).toContain('请填写时段名称');
    });

    it('adds a new window directly in edit state', async () => {
        const { wrapper, state } = mountEditorWithState(namedWindows);

        await wrapper.get('button:not([aria-label])').trigger('click');

        expect(state.value).toEqual([...namedWindows, { rates: {} }]);
        // 新时段自动进入编辑态
        expect(wrapper.find('input').exists()).toBe(true);
    });

    it('moves a window down without modifying its configuration', async () => {
        const wrapper = mountEditor();

        await wrapper.get('button[aria-label="下移"]').trigger('click');

        expect(wrapper.emitted('update:windows')).toEqual([[
            [namedWindows[1], namedWindows[0]],
        ]]);
    });

    it('removes a window by index', async () => {
        const wrapper = mountEditor();

        await wrapper.get('button[aria-label="删除"]').trigger('click');

        expect(wrapper.emitted('update:windows')).toEqual([[
            [namedWindows[1]],
        ]]);
    });
});
