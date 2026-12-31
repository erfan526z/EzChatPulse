import { isThumbnailable } from './thumbs.js';

export interface FileDTO {
  id: number;
  name: string;
  mime: string;
  size: number;
  createdAt: number;
  temporary: boolean;
  inMessages: boolean;
  url: string;
  thumbUrl?: string;
}

export interface StoredFile {
  id: number;
  owner_id: number;
  name: string;
  mime: string;
  size: number;
  sha256: string;
  stored_path: string;
  thumb_path: string | null;
  thumb_size: number | null;
  animated: number;
  created_at: number;
  temporary: number;
  in_messages?: number;
}

export function fileDTO(file: Pick<StoredFile, 'id' | 'name' | 'mime' | 'size' | 'created_at' | 'temporary' | 'in_messages' | 'animated'>): FileDTO {
  const dto: FileDTO = {
    id: file.id,
    name: file.name,
    mime: file.mime,
    size: file.size,
    createdAt: file.created_at,
    temporary: Boolean(file.temporary),
    inMessages: Boolean(file.in_messages),
    url: `/api/files/${file.id}`,
  };
  if (isThumbnailable(file.mime, Boolean(file.animated))) dto.thumbUrl = `${dto.url}?thumb=1`;
  return dto;
}
