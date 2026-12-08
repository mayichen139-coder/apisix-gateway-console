import { ArrowLeftOutlined } from '@ant-design/icons';
import { Breadcrumb, Button } from 'antd';
import { Link } from 'react-router-dom';

export interface Crumb { label: string; to?: string }
export function BreadcrumbBar({ trail, level, back }: { trail: Crumb[]; level: 1 | 2 | 3; back?: string }) {
  return <div className="breadcrumb-bar">
    {back && <Link to={back}><Button type="text" size="small" icon={<ArrowLeftOutlined aria-hidden="true"  />}>返回</Button></Link>}
    <Breadcrumb items={trail.map(({ label, to }) => ({ title: to ? <Link to={to}>{label}</Link> : label }))} />
    <span className={'pill level level-' + level}>{['L1 列表', 'L2 详情', 'L3 编辑'][level - 1]}</span>
  </div>;
}
