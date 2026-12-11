import { surveyRoutes } from "../../../shared/modules/survey/survey.router";
import * as svc from "./survey.service";

async function history(req: any) {
    return svc.recordHistory({
        id: String(req?.id || ""),
        code: req?.code ? String(req.code) : "",
        item_id: req?.item_id ? String(req.item_id) : "",
    });
}

async function submit(req: any) {
    await svc.recordSubmit({
        item_id: String(req?.item_id || ""),
        field_id: String(req?.field_id || ""),
        field_value: req?.field_value ?? "",
    });
    return {};
}

async function complete(req: any) {
    return svc.recordComplete({
        item_id: String(req?.item_id || ""),
        code: String(req?.code || ""),
    });
}

async function upload(req: any) {
    if (!req?.filename || !req?.data) throw "filename and data are required";
    return svc.saveSurveyUpload(String(req.filename), String(req.data));
}

async function formList() {
    const list = await svc.getFormBriefList();
    return { list, total: list.length };
}

async function formCreate(req: any) {
    return svc.createForm(String(req?.form_name || ""));
}

async function formRename(req: any) {
    await svc.renameForm(String(req?.form_name || ""), String(req?.new_name || ""));
    return { ok: true };
}

async function formDelete(req: any) {
    await svc.deleteForm(String(req?.form_name || ""));
    return { ok: true };
}

async function fieldList(req: any) {
    if (!req?.form_name) throw "form_name is required";
    return { list: await svc.getFieldList(String(req.form_name)) };
}

async function fieldCreate(req: any) {
    return {
        field: await svc.createField({
            form_name: String(req?.form_name || ""),
            field_name: String(req?.field_name || ""),
            field_type: req?.field_type || "text",
            required: !!req?.required,
            comment: req?.comment ? String(req.comment) : "",
            placeholder: req?.placeholder ? String(req.placeholder) : "",
        }),
    };
}

async function fieldUpdate(req: any) {
    if (!req?.id) throw "id is required";
    return {
        field: await svc.updateField(String(req.id), {
            field_name: req?.field_name,
            field_type: req?.field_type,
            required: req?.required,
            disabled: req?.disabled,
            comment: req?.comment,
            placeholder: req?.placeholder,
            position: req?.position,
        }),
    };
}

async function fieldDelete(req: any) {
    if (!req?.id) throw "id is required";
    await svc.deleteField(String(req.id));
    return { ok: true };
}

async function radioCreate(req: any) {
    return {
        radio: await svc.createRadio({
            field_id: String(req?.field_id || ""),
            radio_name: String(req?.radio_name || ""),
            has_input: !!req?.has_input,
            input_required: !!req?.input_required,
            input_placeholder: req?.input_placeholder ? String(req.input_placeholder) : "",
        }),
    };
}

async function radioUpdate(req: any) {
    if (!req?.id) throw "id is required";
    await svc.updateRadio(String(req.id), {
        radio_name: req?.radio_name,
        useful: req?.useful,
        has_input: req?.has_input,
        input_required: req?.input_required,
        input_placeholder: req?.input_placeholder,
    });
    return { ok: true };
}

async function radioDelete(req: any) {
    if (!req?.id) throw "id is required";
    await svc.deleteRadio(String(req.id));
    return { ok: true };
}

async function recordList(req: any) {
    if (!req?.form_name) throw "form_name is required";
    return svc.getAllRecords({
        form_name: String(req.form_name),
        page: Number(req?.page || 1),
        page_size: Number(req?.page_size || 10),
        search: req?.search ? String(req.search) : "",
        only_noted: req?.only_noted === true,
    });
}

async function globalSearch(req: any) {
    return { groups: await svc.searchAcrossForms(String(req?.q || "")) };
}

async function recordDelete(req: any) {
    if (!req?.item_id) throw "item_id is required";
    await svc.deleteRecordByItem(String(req.item_id));
    return { ok: true };
}

async function recordNoteAdd(req: any) {
    if (!req?.item_id || !req?.content) throw "item_id and content are required";
    const notes = await svc.addRecordNote({
        item_id: String(req.item_id),
        content: String(req.content),
        author: req?.author ? String(req.author) : undefined,
    });
    return { notes };
}

async function recordNoteDelete(req: any) {
    if (!req?.item_id || !req?.note_id) throw "item_id and note_id are required";
    const notes = await svc.deleteRecordNote({
        item_id: String(req.item_id),
        note_id: String(req.note_id),
    });
    return { notes };
}

async function mikeWatermarks() {
    return svc.getMikeWatermarks();
}

async function mikeSync(req: any) {
    if (!req?.mike_form_id || !req?.form_name) throw "mike_form_id and form_name are required";
    return svc.syncMikeBatch({
        mike_form_id: String(req.mike_form_id),
        form_name: String(req.form_name),
        mike_total_count: req.mike_total_count != null ? Number(req.mike_total_count) : undefined,
        mike_last_submit_at: req.mike_last_submit_at != null ? String(req.mike_last_submit_at) : undefined,
        fields: Array.isArray(req.fields) ? req.fields : [],
        submissions: Array.isArray(req.submissions) ? req.submissions : [],
        update_watermark: req.update_watermark !== false,
    });
}

async function mikeSchemaSync(req: any) {
    if (!req?.form_name) throw "form_name is required";
    return svc.syncMikeSchema({
        form_name: String(req.form_name),
        fields: Array.isArray(req.fields) ? req.fields : [],
        subtitle: req?.subtitle ? String(req.subtitle) : undefined,
    });
}

async function mikePendingNotes() {
    const list = await svc.getPendingMikeNotes();
    return { list };
}

async function mikeNoteSynced(req: any) {
    if (!req?.item_id || !req?.note_id) throw "item_id and note_id are required";
    return svc.markMikeNoteSynced({
        item_id: String(req.item_id),
        note_id: String(req.note_id),
        mike_note_id: req?.mike_note_id ? String(req.mike_note_id) : undefined,
    });
}

export const surveyMount = {
    routes: surveyRoutes,
    handlers: {
        history,
        submit,
        complete,
        upload,
        formList,
        formCreate,
        formRename,
        formDelete,
        fieldList,
        fieldCreate,
        fieldUpdate,
        fieldDelete,
        radioCreate,
        radioUpdate,
        radioDelete,
        recordList,
        globalSearch,
        recordDelete,
        recordNoteAdd,
        recordNoteDelete,
        mikeWatermarks,
        mikeSync,
        mikeSchemaSync,
        mikePendingNotes,
        mikeNoteSynced,
    },
};
