import type {
    MikeSchemaSyncInput,
    MikeSchemaSyncResult,
    MikeSyncBatchInput,
    MikeSyncBatchResult,
    MikeWatermarkEntry,
    PendingMikeNoteItem,
    SurveyFieldEntity,
    SurveyFieldType,
    SurveyFormBrief,
    SurveyGroupedRecord,
    SurveyHistoryResult,
    SurveyNoteEntry,
    SurveyRadioEntity,
} from "./survey.entity";

export const surveyRoutes = {
    base: "/api",
    prefix: "/survey",
    /** 公开：打开填表页拉取表单结构与历史草稿 */
    history: {
        path: "/history",
        request: {} as { id: string; code?: string; item_id?: string },
        response: {} as { success: boolean; data?: SurveyHistoryResult; message?: string },
    },
    /** 公开：提交单个字段值 */
    submit: {
        path: "/submit",
        request: {} as { item_id: string; field_id: string; field_value: string | number | boolean },
        response: {} as { success: boolean; data?: Record<string, never>; message?: string },
    },
    /** 公开：整表完成提交，联动更新订单状态 */
    complete: {
        path: "/complete",
        request: {} as { item_id: string; code: string },
        response: {} as { success: boolean; data?: { submitted: boolean }; message?: string },
    },
    /** 公开：填表页上传附件（base64） */
    upload: {
        path: "/upload",
        request: {} as { filename: string; data: string },
        response: {} as { success: boolean; data?: { url: string; filename: string }; message?: string },
    },

    // 管理端接口
    formList: {
        path: "/form-list",
        request: {} as { auth?: string },
        response: {} as { success: boolean; data?: { list: SurveyFormBrief[]; total: number }; message?: string },
    },
    formCreate: {
        path: "/form-create",
        request: {} as { form_name: string; auth?: string },
        response: {} as { success: boolean; data?: { form_name: string; first_field_id: string }; message?: string },
    },
    formRename: {
        path: "/form-rename",
        request: {} as { form_name: string; new_name: string; auth?: string },
        response: {} as { success: boolean; data?: { ok: boolean }; message?: string },
    },
    formDelete: {
        path: "/form-delete",
        request: {} as { form_name: string; auth?: string },
        response: {} as { success: boolean; data?: { ok: boolean }; message?: string },
    },
    fieldList: {
        path: "/field-list",
        request: {} as { form_name: string; auth?: string },
        response: {} as { success: boolean; data?: { list: SurveyFieldEntity[] }; message?: string },
    },
    fieldCreate: {
        path: "/field-create",
        request: {} as {
            form_name: string;
            field_name: string;
            field_type: SurveyFieldType;
            required?: boolean;
            comment?: string;
            placeholder?: string;
            auth?: string;
        },
        response: {} as { success: boolean; data?: { field: SurveyFieldEntity }; message?: string },
    },
    fieldUpdate: {
        path: "/field-update",
        request: {} as {
            id: string;
            field_name?: string;
            field_type?: SurveyFieldType;
            required?: boolean;
            disabled?: boolean;
            comment?: string;
            placeholder?: string;
            position?: number;
            auth?: string;
        },
        response: {} as { success: boolean; data?: { field: SurveyFieldEntity }; message?: string },
    },
    fieldDelete: {
        path: "/field-delete",
        request: {} as { id: string; auth?: string },
        response: {} as { success: boolean; data?: { ok: boolean }; message?: string },
    },
    radioCreate: {
        path: "/radio-create",
        request: {} as {
            field_id: string;
            radio_name: string;
            has_input?: boolean;
            input_required?: boolean;
            input_placeholder?: string;
            auth?: string;
        },
        response: {} as { success: boolean; data?: { radio: SurveyRadioEntity }; message?: string },
    },
    radioUpdate: {
        path: "/radio-update",
        request: {} as {
            id: string;
            radio_name?: string;
            useful?: boolean;
            has_input?: boolean;
            input_required?: boolean;
            input_placeholder?: string;
            auth?: string;
        },
        response: {} as { success: boolean; data?: { ok: boolean }; message?: string },
    },
    radioDelete: {
        path: "/radio-delete",
        request: {} as { id: string; auth?: string },
        response: {} as { success: boolean; data?: { ok: boolean }; message?: string },
    },
    globalSearch: {
        path: "/global-search",
        request: {} as { q: string; auth?: string },
        response: {} as { success: boolean; data?: { groups: Array<{ form_name: string; total: number }> }; message?: string },
    },
    recordList: {
        path: "/record-list",
        request: {} as { form_name: string; page?: number; page_size?: number; search?: string; only_noted?: boolean; auth?: string },
        response: {} as {
            success: boolean;
            data?: { records: SurveyGroupedRecord[]; fields: SurveyFieldEntity[]; total: number };
            message?: string;
        },
    },
    recordDelete: {
        path: "/record-delete",
        request: {} as { item_id: string; auth?: string },
        response: {} as { success: boolean; data?: { ok: boolean }; message?: string },
    },
    recordNoteAdd: {
        path: "/record-note-add",
        request: {} as { item_id: string; content: string; author?: string; auth?: string },
        response: {} as { success: boolean; data?: { notes: SurveyNoteEntry[] }; message?: string },
    },
    recordNoteDelete: {
        path: "/record-note-delete",
        request: {} as { item_id: string; note_id: string; auth?: string },
        response: {} as { success: boolean; data?: { notes: SurveyNoteEntry[] }; message?: string },
    },
    mikeWatermarks: {
        path: "/mike-watermarks",
        request: {} as { auth?: string },
        response: {} as { success: boolean; data?: { forms: Record<string, MikeWatermarkEntry> }; message?: string },
    },
    mikeSync: {
        path: "/mike-sync",
        request: {} as MikeSyncBatchInput & { auth?: string },
        response: {} as { success: boolean; data?: MikeSyncBatchResult; message?: string },
    },
    mikeSchemaSync: {
        path: "/mike-schema-sync",
        request: {} as MikeSchemaSyncInput & { auth?: string },
        response: {} as { success: boolean; data?: MikeSchemaSyncResult; message?: string },
    },
    mikePendingNotes: {
        path: "/mike-pending-notes",
        request: {} as { auth?: string },
        response: {} as { success: boolean; data?: { list: PendingMikeNoteItem[] }; message?: string },
    },
    mikeNoteSynced: {
        path: "/mike-note-synced",
        request: {} as { item_id: string; note_id: string; mike_note_id?: string; auth?: string },
        response: {} as { success: boolean; data?: { ok: boolean }; message?: string },
    },
} as const;
