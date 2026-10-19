/* Copyright 2026 Mozilla Foundation
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { AnnotationEditor } from "./editor.js";
import { AnnotationEditorType } from "../../shared/util.js";
import { MathClamp } from "../../shared/math_clamp.js";

/**
 * Editor used to add a placeholder for a digital signature, i.e. an unsigned
 * signature field. The user drags a rectangle on the page to define the field.
 */
class SignatureFieldEditor extends AnnotationEditor {
  #hasBeenAddedInUndoStack = false;

  static _type = "signatureField";

  static _editorType = AnnotationEditorType.SIGNATURE_FIELD;

  static #currentParent = null;

  static #currentAC = null;

  static #startEvent = null;

  static #endPoint = null;

  static #band = null;

  constructor(params) {
    super({ ...params, name: "signatureFieldEditor" });
    this.defaultL10nId = "pdfjs-editor-signature-field-editor";
    if (params.rect) {
      const [pageWidth, pageHeight] = this.pageDimensions;
      const [x, y, width, height] = this.getRectInCurrentCoords(
        params.rect,
        pageHeight
      );
      this.x = x / pageWidth;
      this.y = y / pageHeight;
      this.width = width / pageWidth;
      this.height = height / pageHeight;
    }
  }

  /** @inheritdoc */
  static get isDrawer() {
    return true;
  }

  static get supportMultipleDrawings() {
    return false;
  }

  /** @inheritdoc */
  static canCreateNewEmptyEditor() {
    return false;
  }

  static onScaleChangingWhenDrawing(parent) {
    // The rectangle is defined in the layer coordinates, hence it must be
    // dropped when the scale changes.
    parent.endDrawingSession(/* isAborted = */ true);
  }

  static #getPointerCoords({ clientX, clientY }) {
    const start = this.#startEvent;
    let deltaX = clientX - start.clientX;
    let deltaY = clientY - start.clientY;
    switch (this.#currentParent.viewport.rotation) {
      case 90:
        [deltaX, deltaY] = [deltaY, -deltaX];
        break;
      case 180:
        [deltaX, deltaY] = [-deltaX, -deltaY];
        break;
      case 270:
        [deltaX, deltaY] = [-deltaY, deltaX];
        break;
    }
    const {
      scale,
      pageDimensions: [pageWidth, pageHeight],
    } = this.#currentParent;
    const parentWidth = pageWidth * scale;
    const parentHeight = pageHeight * scale;
    return [
      MathClamp(start.offsetX + deltaX, 0, parentWidth),
      MathClamp(start.offsetY + deltaY, 0, parentHeight),
    ];
  }

  static #updateBand() {
    const { offsetX: x0, offsetY: y0 } = this.#startEvent;
    const [x1, y1] = this.#endPoint;
    const { style } = this.#band;
    style.left = `${Math.min(x0, x1)}px`;
    style.top = `${Math.min(y0, y1)}px`;
    style.width = `${Math.abs(x1 - x0)}px`;
    style.height = `${Math.abs(y1 - y0)}px`;
  }

  /** @inheritdoc */
  static startDrawing(parent, uiManager, _isLTR, event) {
    if (this.#currentParent) {
      return;
    }
    this.#currentParent = parent;
    this.#startEvent = {
      clientX: event.clientX,
      clientY: event.clientY,
      offsetX: event.offsetX,
      offsetY: event.offsetY,
    };
    this.#endPoint = [event.offsetX, event.offsetY];

    const band = (this.#band = document.createElement("div"));
    band.className = "signatureFieldBand";
    parent.div.append(band);
    this.#updateBand();

    const ac = (this.#currentAC = new AbortController());
    const signal = parent.combinedSignal(ac);
    const { pointerId } = event;

    window.addEventListener(
      "pointermove",
      e => {
        if (e.pointerId !== pointerId) {
          return;
        }
        this.#endPoint = this.#getPointerCoords(e);
        this.#updateBand();
      },
      { signal }
    );
    window.addEventListener(
      "pointerup",
      e => {
        if (e.pointerId !== pointerId) {
          return;
        }
        this.#endPoint = this.#getPointerCoords(e);
        parent.endDrawingSession(/* isAborted = */ false);
      },
      { signal }
    );
    window.addEventListener(
      "pointercancel",
      e => {
        if (e.pointerId === pointerId) {
          parent.endDrawingSession(/* isAborted = */ true);
        }
      },
      { signal }
    );
    parent.toggleDrawing();
    uiManager._editorUndoBar?.hide();
  }

  /** @inheritdoc */
  static endDrawing(isAborted) {
    const parent = this.#currentParent;
    if (!parent) {
      return null;
    }
    const { offsetX: x0, offsetY: y0 } = this.#startEvent;
    const [x1, y1] = this.#endPoint;

    this.#currentAC?.abort();
    this.#currentAC = null;
    this.#band?.remove();
    this.#band = null;
    this.#currentParent = null;
    this.#startEvent = null;
    this.#endPoint = null;
    parent.toggleDrawing(true);

    const width = Math.abs(x1 - x0);
    const height = Math.abs(y1 - y0);
    if (
      isAborted ||
      width < AnnotationEditor.MIN_SIZE ||
      height < AnnotationEditor.MIN_SIZE
    ) {
      return null;
    }

    // The layer coordinates are the page ones (the layer is rotated with
    // css), up to the scale factor.
    const {
      scale,
      pageDimensions: [, pageHeight],
    } = parent;
    const minX = Math.min(x0, x1) / scale;
    const minY = Math.min(y0, y1) / scale;
    const rect = [
      minX,
      pageHeight - minY - height / scale,
      minX + width / scale,
      pageHeight - minY,
    ];

    const editor = parent.createAndAddNewEditor(
      { offsetX: 0, offsetY: 0 },
      /* isCentered = */ false,
      { rect }
    );
    if (!editor) {
      return null;
    }

    // Let the embedder know that a placeholder has been placed on the page.
    editor.#dispatchSignatureRequested();
    return editor;
  }

  #dispatchSignatureRequested() {
    this._uiManager._eventBus.dispatch("digitalsignaturerequested", {
      source: this,
      id: this.id,
      pageNumber: this.pageIndex + 1,
      rect: this.getPDFRect(),
      fieldName: this._uiManager.signaturePlaceholderName || null,
    });
  }

  /** @inheritdoc */
  dblclick(event) {
    if (event.target.nodeName === "BUTTON") {
      return;
    }
    this.#dispatchSignatureRequested();
  }

  /** @inheritdoc */
  get isResizable() {
    return true;
  }

  /** @inheritdoc */
  rebuild() {
    if (!this.parent) {
      return;
    }
    super.rebuild();
    if (this.div === null) {
      return;
    }
    if (!this.isAttachedToDOM) {
      // At some point this editor was removed and we're rebuilding it,
      // hence we must add it to its parent.
      this.parent.add(this);
    }
  }

  /** @inheritdoc */
  onceAdded(focus) {
    this._isDraggable = true;
    if (focus) {
      this.div.focus();
    }
  }

  /** @inheritdoc */
  render() {
    if (this.div) {
      return this.div;
    }

    let baseX, baseY;
    if (this._isCopy) {
      baseX = this.x;
      baseY = this.y;
    }

    super.render();

    const label = document.createElement("span");
    label.className = "signatureFieldLabel";
    label.setAttribute("data-l10n-id", "pdfjs-editor-signature-field-label");
    this.addContainer(label);

    this.setDims();
    if (this._isCopy) {
      this._moveAfterPaste(baseX, baseY);
    } else {
      this.fixAndSetPosition();
    }

    if (!this.#hasBeenAddedInUndoStack) {
      this.parent.addUndoableEditor(this);
      this.#hasBeenAddedInUndoStack = true;
    }

    return this.div;
  }

  /** @inheritdoc */
  static async deserialize(data, parent, uiManager) {
    const editor = await super.deserialize(data, parent, uiManager);
    editor.#hasBeenAddedInUndoStack = false;
    return editor;
  }

  /** @inheritdoc */
  serialize(isForCopying = false, context = null) {
    if (this.isEmpty()) {
      return null;
    }
    const serialized = super.serialize(isForCopying, context);
    if (isForCopying) {
      serialized.isCopy = true;
      return serialized;
    }
    serialized.fieldName = this._uiManager.signaturePlaceholderName || null;
    return serialized;
  }
}

export { SignatureFieldEditor };
