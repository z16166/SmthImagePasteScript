// ==UserScript==
// @name         水木社区发帖 Ctrl+V 贴图自动上传 (完美适配发帖/回复/编辑)
// @namespace    http://tampermonkey.net/
// @version      2.6
// @description  发帖页已不再加载 Plupload。Ctrl+V 后直接上传，并刷新附件列表
// @author       z16166
// @match        *://www.newsmth.net/nForum/*
// @match        *://*.mysmth.net/nForum/*
// @grant        none
// @license MIT
// ==/UserScript==

(function() {
    'use strict';

    console.log("【水木贴图助手】脚本已注入！正在全局静默监听...");

    let lastPasteTime = 0;
    let lastPasteSize = 0;

    // 将图片 Blob 转换为 JPG 格式的 Blob
    function convertToJpg(blob) {
        return new Promise((resolve, reject) => {
            const url = URL.createObjectURL(blob);
            const img = new Image();
            img.onload = () => {
                URL.revokeObjectURL(url);
                const canvas = document.createElement('canvas');
                canvas.width = img.width;
                canvas.height = img.height;
                const ctx = canvas.getContext('2d');
                
                // 填充白色背景，防止带透明通道的图片转换后背景变黑
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                
                ctx.drawImage(img, 0, 0);
                canvas.toBlob((resultBlob) => {
                    if (resultBlob) {
                        resolve(resultBlob);
                    } else {
                        reject(new Error('Canvas toBlob failed'));
                    }
                }, 'image/jpeg', 0.9); // 0.9 压缩质量
            };
            img.onerror = (err) => {
                URL.revokeObjectURL(url);
                reject(err);
            };
            img.src = url;
        });
    }

    // 新版桌面壳不再加载 Plupload，附件表也不会自己刷新。发新帖/回复走会话临时附件；编辑已有文章才带文章号。
    let shownFiles = [];

    function attachmentTarget() {
        const raw = location.hash.startsWith('#!')
            ? location.hash.slice(2)
            : location.pathname.replace(/^\/nForum\//, '');
        const path = decodeURIComponent(raw).split('?')[0].split('#')[0];
        const compose = path.match(/^article\/([A-Za-z][A-Za-z0-9_.-]{0,31})\/(?:post|tmpl)(?:\/\d{1,10})?$/);
        if (compose) return { board: compose[1], id: '' };
        const edit = path.match(/^article\/([A-Za-z][A-Za-z0-9_.-]{0,31})\/edit\/(\d{1,10})$/);
        if (edit) return { board: edit[1], id: edit[2] };
        return null;
    }

    function attachmentUrl(action, fileName) {
        const target = attachmentTarget();
        if (!target) return null;
        let url = '/nForum/att/' + target.board + '/' + action + (target.id ? '/' + target.id : '') + '.json';
        if (fileName) url += '?name=' + encodeURIComponent(fileName);
        return url;
    }

    function setUploadStatus(text) {
        const status = document.querySelector('#upload .upload-msg');
        if (status) status.textContent = text;
    }

    function formatSize(num) {
        num = Number(num) || 0;
        const units = [['TB', 1099511627776], ['GB', 1073741824], ['MB', 1048576], ['KB', 1024]];
        if (num < 1024) return num + 'B';
        for (const [unit, size] of units) {
            if (num >= size) return Math.round(num / size) + unit;
        }
        return num + 'B';
    }

    function normalizeFiles(data) {
        const list = Array.isArray(data) ? data
            : (data && Array.isArray(data.list) ? data.list : null);
        if (!list) return null;
        return list.map((file, index) => ({
            name: String(file.name || file.filename || ''),
            size: Number(file.size) || 0,
            no: Number(file.no) || index + 1
        })).filter((file) => file.name);
    }

    function renderAttachmentList(files) {
        const table = document.getElementById('upload_result');
        if (!table) return;
        let tbody = table.querySelector('tbody');
        if (!tbody) {
            tbody = document.createElement('tbody');
            const tfoot = table.querySelector('tfoot');
            if (tfoot) table.insertBefore(tbody, tfoot);
            else table.appendChild(tbody);
        }
        tbody.replaceChildren();
        let total = 0;
        files.forEach((file) => {
            total += file.size;
            const row = document.createElement('tr');
            const noCell = document.createElement('td');
            noCell.textContent = file.no + '.';
            const nameCell = document.createElement('td');
            nameCell.textContent = file.name;
            const sizeCell = document.createElement('td');
            sizeCell.textContent = formatSize(file.size);
            const opCell = document.createElement('td');
            const remove = document.createElement('a');
            remove.href = 'javascript:void(0)';
            remove.dataset.remove = file.name;
            remove.dataset.no = String(file.no);
            remove.textContent = '删除';
            opCell.appendChild(remove);
            row.append(noCell, nameCell, sizeCell, opCell);
            tbody.appendChild(row);
        });
        // post.css 里 #upload_result tbody { display:none }，清空行内样式盖不住这条规则。
        tbody.style.display = files.length ? 'table-row-group' : 'none';
        const count = document.getElementById('upload_num_count');
        const size = document.getElementById('upload_size_count');
        if (count) count.textContent = String(files.length);
        if (size) size.textContent = formatSize(total);
    }

    function rememberFile(file) {
        shownFiles = shownFiles.filter((item) => item.name !== file.name);
        shownFiles.push(file);
        shownFiles.sort((a, b) => a.no - b.no);
        renderAttachmentList(shownFiles);
    }

    function nforumHeaders() {
        return {
            'X-Requested-With': 'XMLHttpRequest',
            'X-NForum-Desktop': '85'
        };
    }

    function refreshAttachmentList(fallbackFile) {
        const url = attachmentUrl('ajax_list');
        if (!url) {
            if (fallbackFile) rememberFile(fallbackFile);
            return Promise.resolve();
        }
        return fetch(url, {
            credentials: 'same-origin',
            headers: nforumHeaders()
        }).then(async (response) => {
            const text = await response.text();
            console.log('【水木贴图助手】附件列表:', text.slice(0, 500));
            let data = null;
            try {
                data = JSON.parse(text);
            } catch (err) {
                data = null;
            }
            const files = normalizeFiles(data);
            if (files && files.length) {
                shownFiles = files;
                renderAttachmentList(shownFiles);
                return;
            }
            if (fallbackFile) rememberFile(fallbackFile);
        }).catch((err) => {
            console.error('【水木贴图助手】读取附件列表失败:', err);
            if (fallbackFile) rememberFile(fallbackFile);
        });
    }

    function removeUploadTag(no) {
        const box = document.getElementById('post_content');
        if (!box || !no) return;
        box.value = box.value.replace('[upload=' + no + '][/upload]', '');
    }

    document.addEventListener('click', function(e) {
        const link = e.target.closest && e.target.closest('#upload_result a[data-remove]');
        if (!link) return;
        e.preventDefault();
        const name = link.dataset.remove;
        const no = link.dataset.no;
        if (!name || !confirm('确认删除附件(' + name + ')?')) return;
        const url = attachmentUrl('ajax_delete', name);
        if (!url) return;
        // nginx 不转发 DELETE，会直接 502。POST 且带上表单正文才会进到删除接口。
        fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            headers: Object.assign(nforumHeaders(), {
                'Content-Type': 'application/x-www-form-urlencoded'
            }),
            body: 'name=' + encodeURIComponent(name)
        }).then(async (response) => {
            const text = await response.text();
            let data = null;
            try {
                data = JSON.parse(text);
            } catch (err) {
                data = null;
            }
            if (!response.ok || (data && Number(data.ajax_st) === 0)) {
                const msg = (data && data.ajax_msg) || ('HTTP ' + response.status);
                alert('水木贴图助手：删除失败：' + msg);
                return;
            }
            shownFiles = shownFiles.filter((file) => file.name !== name);
            renderAttachmentList(shownFiles);
            removeUploadTag(no);
            setUploadStatus(shownFiles.length ? '已删除 ' + name : '');
        }).catch((err) => {
            alert('水木贴图助手：删除失败：' + (err && err.message ? err.message : err));
        });
    });

    // HTML5 上传：查询参数 name 是文件名，正文是原始字节。成功响应里的 no 就是 [upload=n]。
    function uploadFile(fileBlob, fileName, mimeType) {
        console.log(`【水木贴图助手】准备上传文件: ${fileName}, 大小: ${fileBlob.size} 字节, 类型: ${mimeType}`);
        const url = attachmentUrl('ajax_add', fileName);
        const box = document.getElementById('post_content');
        if (!url || !box) {
            console.error("【水木贴图助手】❌ 当前地址无法对应附件接口，或找不到发帖框。", location.href);
            setUploadStatus('上传失败');
            alert('水木贴图助手：当前不是发帖、回复或编辑页，无法上传。');
            return;
        }

        setUploadStatus('正在上传…');
        fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            headers: Object.assign(nforumHeaders(), {
                'Content-Type': 'application/octet-stream'
            }),
            body: fileBlob
        }).then(async (response) => {
            const text = await response.text();
            let data = null;
            try {
                data = JSON.parse(text);
            } catch (err) {
                data = null;
            }
            if (!response.ok || !data || Number(data.ajax_st) !== 1 || !data.no) {
                const msg = (data && data.ajax_msg) || ('HTTP ' + response.status);
                console.error("【水木贴图助手】❌ 上传失败:", msg, text.slice(0, 300));
                setUploadStatus('上传失败');
                alert('水木贴图助手：上传失败：' + msg);
                return;
            }

            box.value += '[upload=' + data.no + '][/upload]';
            if (typeof data.exif === 'string' && data.exif !== '') {
                box.value += '\n' + data.exif.replace(/\\n/g, '\n');
            }
            const uploaded = {
                name: typeof data.name === 'string' && data.name ? data.name : fileName,
                size: Number(data.size) || fileBlob.size,
                no: Number(data.no)
            };
            setUploadStatus('已插入 [upload=' + data.no + ']');
            console.log("【水木贴图助手】🚀 上传成功，已插入 [upload=" + data.no + "]");
            return refreshAttachmentList(uploaded);
        }).catch((err) => {
            console.error("【水木贴图助手】❌ 上传请求失败:", err);
            setUploadStatus('上传失败');
            alert('水木贴图助手：上传失败：' + (err && err.message ? err.message : err));
        });
    }

    // 直接监听整个 document 的 paste 事件
    document.addEventListener('paste', function(e) {
        // 【关键判断】：如果触发粘贴的元素不是发帖输入框，就无视它，当作没发生
        if (!e.target || e.target.id !== 'post_content') {
            return;
        }

        console.log("【水木贴图助手】💥 精准捕获到发帖框内的粘贴(paste)事件！");

        const clipboardData = e.clipboardData || window.clipboardData;
        if (!clipboardData) return;

        const items = clipboardData.items;
        let foundImage = false;

        for (let i = 0; i < items.length; i++) {
            const item = items[i];

            if (item.kind === 'file' && item.type.indexOf('image/') !== -1) {
                foundImage = true;
                const blob = item.getAsFile();
                if (!blob) continue;

                e.preventDefault(); // 拦截默认行为

                const currentTime = new Date().getTime();
                // 1秒防手抖去重
                if (currentTime - lastPasteTime < 1000 && blob.size === lastPasteSize) {
                    console.log("【水木贴图助手】拦截到重复手抖操作，已去重。");
                    return;
                }

                lastPasteTime = currentTime;
                lastPasteSize = blob.size;

                console.log(`【水木贴图助手】成功提取剪贴板图片！原始大小: ${blob.size} 字节, 格式: ${item.type}`);

                if (item.type === 'image/jpeg' || item.type === 'image/jpg') {
                    console.log("【水木贴图助手】图片本身已是 JPG 格式，无需转换。直接上传...");
                    const fileName = "paste_image_" + currentTime + ".jpg";
                    uploadFile(blob, fileName, item.type);
                } else {
                    console.log("【水木贴图助手】正在转换为 JPG 格式...");
                    convertToJpg(blob).then((jpgBlob) => {
                        const fileName = "paste_image_" + currentTime + ".jpg";
                        uploadFile(jpgBlob, fileName, 'image/jpeg');
                    }).catch((err) => {
                        console.error("【水木贴图助手】❌ 图片转换为 JPG 失败，将使用原始格式上传:", err);
                        const fileExtension = item.type.split('/')[1] || 'png';
                        const fileName = "paste_image_" + currentTime + "." + fileExtension;
                        uploadFile(blob, fileName, item.type);
                    });
                }
            }
        }

        if (!foundImage) {
            console.log("【水木贴图助手】剪贴板中无图片。");
        }
    });
})();